// Backups taken on request (server/backup-requests.js, #129): the folder the deploy script writes
// a request into through Kudu, and the answer the server writes back. The backups themselves are
// stubbed here, except in the last tests, which check takeNow in backup.js.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { POLL_MS, REQUEST_NAME, makeBackupRequests, requestTime, scheduleBackupRequests } from "../server/backup-requests.js";
import { makeBackups } from "../server/backup.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backup-requests-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T = Date.UTC(2026, 11, 2, 10, 3, 32);
const MINUTE = 60_000;
let n = 0;
const folder = () => path.join(tmp, `requests-${++n}`);
/** A request's id for a time: deploy-20261202T100332Z-<8 hex>. */
const idAt = (ms, hex = "1a2b3c4d") => `deploy-${new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, "")}-${hex}`;
const ask = (dir, id) => fs.writeFileSync(path.join(dir, `${id}.request`), "{}");
const answerOf = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"));
const files = (dir) => fs.readdirSync(dir).sort();

/** A stand-in for makeBackups: counts the backups taken and answers what it is told. */
function stubBackups(result = { stored: true, name: "calories-2026-12-02T10-03-40Z.db", bytes: 458752 }) {
  const b = { taken: 0, takeNow: async () => {
    b.taken += 1;
    return typeof result === "function" ? result() : result;
  } };
  return b;
}

test("a request's name carries its time, and nothing else is a request", () => {
  const id = idAt(T);
  assert.equal(id, "deploy-20261202T100332Z-1a2b3c4d");
  assert.equal(requestTime(`${id}.request`), T);
  for (const kind of ["request", "taken", "json", "json.writing"]) assert.match(`${id}.${kind}`, REQUEST_NAME);
  for (const name of [
    "notes.txt", `${id}.request.txt`, `../${id}.request`, `${id}.REQUEST`, "deploy-20261202T100332Z-1A2B3C4D.request",
    "deploy-20261202T100332Z-1a2b3c4.request", "calories.db", `x${id}.request`,
  ]) assert.doesNotMatch(name, REQUEST_NAME, name);
  assert.ok(Number.isNaN(requestTime("notes.txt")));
});

test("a request is taken, one backup is made, and the answer is written beside it", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T + 5000, log: (l) => said.push(l) });
  assert.ok(fs.statSync(dir).isDirectory(), "the server makes the folder");
  const id = idAt(T);
  ask(dir, id);
  await requests.poll();
  assert.equal(backups.taken, 1);
  assert.deepEqual(answerOf(dir, id), { stored: true, name: "calories-2026-12-02T10-03-40Z.db", bytes: 458752 });
  assert.deepEqual(files(dir), [`${id}.json`], "the request and its .taken are gone; only the answer is left");
  assert.match(said.join("\n"), /Backup requested \(deploy-20261202T100332Z-1a2b3c4d\): stored as calories-2026-12-02T10-03-40Z\.db; answered\./);
  // A look with nothing asked takes no backup.
  await requests.poll();
  assert.equal(backups.taken, 1);
});

test("while the backup runs the request is .taken, so the script can tell taken from not seen", async () => {
  const dir = folder();
  let release;
  const backups = { takeNow: () => new Promise((resolve) => (release = () => resolve({ stored: true, name: "calories-x.db", bytes: 1 }))) };
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: () => {} });
  const id = idAt(T);
  ask(dir, id);
  const polling = requests.poll();
  while (!release) await new Promise(setImmediate);
  assert.deepEqual(files(dir), [`${id}.taken`]);
  // A second look while one is under way does nothing.
  await requests.poll();
  release();
  await polling;
  assert.deepEqual(files(dir), [`${id}.json`]);
});

test("a look while a backup asked for is under way takes nothing, even a request made a minute later", async () => {
  const dir = folder();
  let clock = T;
  let inFlight = 0;
  let most = 0;
  let release;
  // The first backup waits to be released; any other returns at once, so a second look that
  // wrongly takes a request fails the test rather than hanging it.
  let calls = 0;
  const backups = { takeNow: async () => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    if (++calls === 1) await new Promise((resolve) => (release = resolve));
    inFlight -= 1;
    return { stored: true, name: "calories-x.db", bytes: 1 };
  } };
  const requests = makeBackupRequests({ dir, backups, now: () => clock, log: () => {} });
  ask(dir, idAt(T, "00000001"));
  const first = requests.poll();
  while (!release) await new Promise(setImmediate);
  clock = T + 61_000;
  const second = idAt(clock, "00000002");
  ask(dir, second);
  const firstRelease = release;
  await requests.poll();
  assert.ok(files(dir).includes(`${second}.request`), "the second request was taken while the first backup ran");
  firstRelease();
  await first;
  assert.equal(most, 1);
});

test("requests made together get one backup and the same answer; a failure is answered with its reason", async () => {
  const dir = folder();
  const backups = stubBackups({ stored: false, error: "Blob storage refused the backup (HTTP 403, AuthorizationPermissionMismatch)." });
  const requests = makeBackupRequests({ dir, backups, now: () => T + 2000, log: () => {} });
  const a = idAt(T, "aaaaaaaa");
  const b = idAt(T + 1000, "bbbbbbbb");
  ask(dir, a);
  ask(dir, b);
  await requests.poll();
  assert.equal(backups.taken, 1);
  for (const id of [a, b]) assert.deepEqual(answerOf(dir, id), { stored: false, error: "Blob storage refused the backup (HTTP 403, AuthorizationPermissionMismatch)." });
});

test("a request more than 10 minutes from now is removed, never acted on; other files are left alone", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  const old = idAt(T - 11 * MINUTE, "0000000a");
  const ahead = idAt(T + 11 * MINUTE, "0000000b");
  ask(dir, old);
  ask(dir, ahead);
  for (const other of ["notes.txt", "deploy-x.request", "calories.db"]) fs.writeFileSync(path.join(dir, other), "x");
  await requests.poll();
  assert.equal(backups.taken, 0);
  assert.deepEqual(files(dir), ["calories.db", "deploy-x.request", "notes.txt"]);
  assert.match(said.join("\n"), /removed 2 requests made more than 10 minutes from now, too far to act on \(the first: deploy-20261202T095232Z-0000000a\.request\)/);
});

test("a flood of old requests is one line in the log, not one each", async () => {
  const dir = folder();
  const said = [];
  const requests = makeBackupRequests({ dir, backups: stubBackups(), now: () => T, log: (l) => said.push(l) });
  for (let i = 0; i < 3000; i++) ask(dir, idAt(T - 60 * MINUTE, i.toString(16).padStart(8, "0")));
  await requests.poll();
  assert.deepEqual(files(dir), []);
  assert.equal(said.length, 1, said.slice(0, 3).join("\n"));
  assert.match(said[0], /removed 3000 requests made more than 10 minutes from now/);
});

test("requests within a minute of the last backup asked for wait for the next look after it", async () => {
  const dir = folder();
  let clock = T;
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => clock, log: () => {} });
  ask(dir, idAt(T, "00000001"));
  await requests.poll();
  assert.equal(backups.taken, 1);
  clock = T + 30_000;
  const second = idAt(clock, "00000002");
  ask(dir, second);
  await requests.poll();
  assert.equal(backups.taken, 1, "a second backup within the minute");
  assert.ok(files(dir).includes(`${second}.request`), "the request waits");
  clock = T + 61_000;
  await requests.poll();
  assert.equal(backups.taken, 2);
  assert.ok(answerOf(dir, second).stored);
});

test("at most 20 requests are taken in one look; a flood beyond them is removed unanswered", async () => {
  const dir = folder();
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: () => {} });
  const ids = Array.from({ length: 25 }, (_, i) => idAt(T, i.toString(16).padStart(8, "0")));
  for (const id of ids) ask(dir, id);
  await requests.poll();
  assert.equal(backups.taken, 1);
  assert.equal(files(dir).filter((f) => f.endsWith(".json")).length, 20);
  assert.equal(files(dir).filter((f) => f.endsWith(".request")).length, 0);
});

test("answers, and .taken files a stopped server left, go after a day", async () => {
  const dir = folder();
  const requests = makeBackupRequests({ dir, backups: stubBackups(), now: () => T, log: () => {} });
  const old = idAt(T - 25 * 60 * MINUTE, "0000000a");
  const young = idAt(T - 60 * MINUTE, "0000000b");
  for (const name of [`${old}.json`, `${old}.taken`, `${young}.json`, `${young}.taken`, `${old}.json.writing`]) fs.writeFileSync(path.join(dir, name), "{}");
  await requests.poll();
  assert.deepEqual(files(dir), [`${young}.json`, `${young}.taken`]);
});

test("a folder removed after start is made again on the next look, and requests work again", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  fs.rmSync(dir, { recursive: true });
  await requests.poll();
  assert.ok(fs.statSync(dir).isDirectory());
  assert.match(said.join("\n"), /was gone; made it again/);
  const id = idAt(T);
  ask(dir, id);
  await requests.poll();
  assert.equal(backups.taken, 1);
  assert.ok(answerOf(dir, id).stored);
});

test("a folder that cannot be read is said once in the log, and a look never throws", async () => {
  const parent = folder();
  fs.mkdirSync(parent);
  const dir = path.join(parent, "requests");
  const said = [];
  const requests = makeBackupRequests({ dir, backups: stubBackups(), now: () => T, log: (l) => said.push(l) });
  // A file where the folder should be: it cannot be read as a folder, nor made one.
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, "not a folder");
  await requests.poll();
  await requests.poll();
  assert.equal(said.filter((l) => /^Backup requests: /.test(l)).length, 1, said.join("\n"));
});

test("one bad entry stops no other request: a directory named like an answer or like a request is left alone, said once", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  // A day-old directory named like an answer, and a fresh directory named like a request.
  const oldDir = `${idAt(T - 25 * 60 * MINUTE, "0000000d")}.json`;
  const reqDir = `${idAt(T, "0000000e")}.request`;
  fs.mkdirSync(path.join(dir, oldDir));
  fs.mkdirSync(path.join(dir, reqDir));
  const id = idAt(T, "00000001");
  ask(dir, id);
  for (let i = 0; i < 3; i++) await requests.poll();
  assert.equal(backups.taken, 1);
  assert.ok(answerOf(dir, id).stored);
  assert.deepEqual(files(dir), [oldDir, `${id}.json`, reqDir].sort());
  for (const name of [oldDir, reqDir]) {
    assert.equal(said.filter((l) => l.startsWith(`Backup requests: ${name}: `)).length, 1, said.join("\n"));
    assert.match(said.join("\n"), new RegExp(`${name.replace(/\./g, "\\.")}: named like a request, but not a plain file; left alone`));
  }
});

test("a removal that fails is said once, and the look carries on with the rest", async (t) => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  const stuck = `${idAt(T - 60 * MINUTE, "0000000a")}.request`;
  fs.writeFileSync(path.join(dir, stuck), "{}");
  // The module removes through this same fs.promises object, so wrapping it here reaches it.
  const realRm = fs.promises.rm;
  fs.promises.rm = async (file, options) => {
    if (path.basename(file) === stuck) throw Object.assign(new Error(`EACCES: permission denied, unlink '${file}'`), { code: "EACCES" });
    return realRm(file, options);
  };
  t.after(() => {
    fs.promises.rm = realRm;
  });
  const id = idAt(T, "00000001");
  ask(dir, id);
  for (let i = 0; i < 3; i++) await requests.poll();
  assert.equal(backups.taken, 1);
  assert.ok(answerOf(dir, id).stored, "the request beside the stuck one went unanswered");
  assert.equal(said.filter((l) => l.startsWith(`Backup requests: ${stuck}: EACCES`)).length, 1, said.join("\n"));
});

test("a name with a time that is not a real time is no request, and ends no look", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  const bad = ["deploy-20261399T999999Z-0000000a.request", "deploy-20260230T100332Z-0000000b.request"];
  for (const name of bad) fs.writeFileSync(path.join(dir, name), "{}");
  assert.ok(Number.isNaN(requestTime(bad[0])) && Number.isNaN(requestTime(bad[1])));
  const id = idAt(T);
  ask(dir, id);
  await requests.poll();
  await requests.poll();
  assert.equal(backups.taken, 1, said.join("\n"));
  assert.ok(answerOf(dir, id).stored);
  for (const name of bad) {
    assert.ok(files(dir).includes(name));
    assert.equal(said.filter((l) => l === `Backup requests: ${name}: named like a request, but its time is not a real time; left alone.`).length, 1, said.join("\n"));
  }
  assert.doesNotMatch(said.join("\n"), /Invalid time value/);
});

test("an answer is never written through a name already there: the temporary file is made exclusively", async () => {
  const dir = folder();
  const said = [];
  const backups = stubBackups();
  const requests = makeBackupRequests({ dir, backups, now: () => T, log: (l) => said.push(l) });
  const blocked = idAt(T, "0000000b");
  const fine = idAt(T, "0000000c");
  fs.writeFileSync(path.join(dir, `${blocked}.json.writing`), "planted");
  ask(dir, blocked);
  ask(dir, fine);
  await requests.poll();
  assert.equal(backups.taken, 1);
  assert.equal(fs.readFileSync(path.join(dir, `${blocked}.json.writing`), "utf8"), "planted", "the planted file was written over");
  assert.ok(!files(dir).includes(`${blocked}.json`));
  assert.ok(answerOf(dir, fine).stored, "the other request went unanswered");
  assert.match(said.join("\n"), new RegExp(`${blocked}\\.json\\.writing is already there, so no answer was written; it was left alone`));
  assert.match(said.join("\n"), /answered 1 of 2\./);
});

test("an answer is never written through a link planted in its place", async (t) => {
  const dir = folder();
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(path.dirname(dir), `target-${n}.db`);
  fs.writeFileSync(target, "the live database");
  const id = idAt(T, "0000000f");
  try {
    fs.symlinkSync(target, path.join(dir, `${id}.json.writing`), "file");
  } catch (err) {
    t.skip(`this system will not make a file link here (${err.code}), as Windows without Developer Mode will not`);
    return;
  }
  const requests = makeBackupRequests({ dir, backups: stubBackups(), now: () => T, log: () => {} });
  ask(dir, id);
  await requests.poll();
  assert.equal(fs.readFileSync(target, "utf8"), "the live database", "the answer was written through the link");
});

test("the folder is looked at every 15 seconds, on timers that do not keep the process alive", async () => {
  const timers = [];
  let polls = 0;
  scheduleBackupRequests({ poll: async () => (polls += 1) }, (fn, ms) => {
    const timer = { fn, ms, unrefd: false, unref() {
      this.unrefd = true;
      return this;
    } };
    timers.push(timer);
    return timer;
  });
  assert.equal(POLL_MS, 15_000);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, POLL_MS);
  assert.ok(timers[0].unrefd);
  await timers[0].fn();
  assert.equal(polls, 1);
  assert.equal(timers.length, 2, "it looks again after each look");
});

/** A small database file to back up. */
function smallDb() {
  const file = path.join(tmp, `db-${++n}.db`);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO users (name) VALUES ('Ann');");
  return db;
}

test("takeNow answers the backup's name and size, or why it failed, and never throws", async () => {
  const db = smallDb();
  const stored = [];
  const ok = makeBackups({ db, backup: null, tmpDir: path.join(tmp, `copies-${++n}`), log: () => {}, now: () => T, upload: async (name, file) => stored.push({ name, bytes: fs.statSync(file).size }) });
  const result = await ok.takeNow();
  assert.deepEqual(result, { stored: true, name: "calories-2026-12-02T10-03-32Z.db", bytes: stored[0].bytes });
  assert.ok(result.bytes > 0);
  const failing = makeBackups({ db, backup: null, tmpDir: path.join(tmp, `copies-${++n}`), log: () => {}, upload: async () => {
    throw new Error("Blob storage refused the backup (HTTP 403).");
  } });
  assert.deepEqual(await failing.takeNow(), { stored: false, error: "Blob storage refused the backup (HTTP 403)." });
  assert.equal(await failing.runOnce(), false);
  db.close();
});

test("backups run one at a time: one asked for waits for one under way, and the other way round", async () => {
  // The check of the copy is held until the test lets it go. While the first backup is held
  // there, the second must not have reached its own copy and check at all. Without the queue the
  // second starts at once and reaches the check before the first is let go, every time.
  const db = smallDb();
  for (let round = 0; round < 50; round++) {
    let entered = 0;
    let release = null;
    const check = async () => {
      entered += 1;
      if (entered === 1) await new Promise((resolve) => (release = resolve));
    };
    const backups = makeBackups({ db, backup: null, check, tmpDir: path.join(tmp, `copies-${++n}`), log: () => {}, upload: async () => {} });
    const scheduled = backups.runOnce();
    const asked = backups.takeNow();
    while (!release) await new Promise(setImmediate);
    for (let i = 0; i < 10; i++) await new Promise(setImmediate);
    assert.equal(entered, 1, `round ${round}: the second backup reached its check while the first was held there`);
    release();
    assert.equal(await scheduled, true);
    assert.equal((await asked).stored, true);
    assert.equal(entered, 2);
  }
  db.close();
});
