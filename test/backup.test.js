import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import * as sqlite from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  PUT_BLOB_MAX_BYTES, backupName, checkCopy, checksStillRunning, copiesStillRunning, copySize, makeBackups, makeBlobUploader, scheduleBackups, snapshot, uploadTimeoutMs,
} from "../server/backup.js";
import { openDb } from "../server/db.js";
import { listenOn } from "./serve.js";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const CONTAINER = "https://acct.blob.core.windows.net/db";
const IDENTITY = "http://identity.test/token";

/** A file of `size` bytes in a folder of its own, each byte different from its neighbours. */
function fileOf(size) {
  const file = path.join(fs.mkdtempSync(path.join(tmpDir, "file-")), "copy.db");
  fs.writeFileSync(file, Buffer.alloc(size, Buffer.from(Array.from({ length: 251 }, (_, i) => (i * 7) % 251))));
  return file;
}

/**
 * Every read stream the uploader opens from now until the test ends. The uploader calls
 * fs.createReadStream on the same module object, so wrapping it here sees each one.
 */
function watchReads(t, replace) {
  const real = fs.createReadStream;
  const opened = [];
  fs.createReadStream = (...args) => {
    const stream = replace ? replace(...args) : real(...args);
    opened.push(stream);
    return stream;
  };
  t.after(() => {
    fs.createReadStream = real;
  });
  return opened;
}

/** Resolves once `stream` has closed, or rejects after `ms`. */
async function closedWithin(stream, ms = 2000) {
  if (stream.closed || stream.destroyed) return;
  await once(stream, "close", { signal: AbortSignal.timeout(ms) });
}

/** A file of `size` zero bytes, made without writing them. */
function emptyFileOf(size) {
  const file = path.join(fs.mkdtempSync(path.join(tmpDir, "big-")), "copy.db");
  fs.writeFileSync(file, "");
  fs.truncateSync(file, size);
  return file;
}

/** The host's identity endpoint: it hands out `token` and keeps what it was asked. */
function identity(token = "tok-123") {
  const asked = [];
  const fetch = async (url, init = {}) => {
    asked.push({ url, ...init });
    return Response.json({ access_token: token });
  };
  return { fetch, asked };
}

/**
 * A stand-in for Blob Storage on a port of this machine, reached over real HTTP so the test
 * sees the request as the network carries it. It answers Put Blob by keeping the body, and
 * refuses a name it holds already when asked to (If-None-Match: *) with 412, as Microsoft
 * documents for an unmet condition on a write. It says "100 Continue" to a request that
 * expects it, unless `silent`, or only after `lateContinueMs`, reading nothing until then.
 * `respond(seen)` may answer a request otherwise: { status, code } after reading the body;
 * the same with `early: true` at once instead of "100 Continue", with `continueThen: true`
 * at once after "100 Continue" and before any of the body, or with `midway: true` as
 * soon as the first bytes of the body are in (reading on, and finishing the answer at the
 * end, so the connection is not reset under it); "pause" to never read the body; or "hold"
 * to read it all and never answer.
 */
async function blobServer({ existing = {}, respond, silent = false, lateContinueMs = 0 } = {}) {
  const blobs = new Map(Object.entries(existing).map(([name, text]) => [name, Buffer.from(text)]));
  const requests = [];
  const head = (res, status, code) => res.writeHead(status, code ? { "x-ms-error-code": code } : {});
  const answer = (res, status, code) => head(res, status, code).end();
  const server = http.createServer();
  server.on("request", (req, res) => handle(req, res, false));
  server.on("checkContinue", (req, res) => handle(req, res, true));
  function handle(req, res, expectsContinue) {
    const seen = { method: req.method, url: req.url, headers: req.headers, bytes: 0, continued: false, socket: req.socket };
    requests.push(seen);
    // The uploader hangs up on purpose when it gives up; that is not this server's failure.
    req.on("error", () => {});
    res.on("error", () => {});
    const special = respond?.(seen);
    if (special?.early) return answer(res, special.status, special.code);
    if (special?.continueThen) {
      res.writeContinue();
      seen.continued = true;
      return answer(res, special.status, special.code);
    }
    const sayContinue = () => {
      res.writeContinue();
      seen.continued = true;
    };
    if (special === "pause") {
      if (expectsContinue && !silent) sayContinue();
      return req.pause();
    }
    const chunks = [];
    req.on("data", (chunk) => {
      seen.bytes += chunk.length;
      if (special?.midway && !res.headersSent) head(res, special.status, special.code).flushHeaders();
      if (!special) chunks.push(chunk);
    });
    req.on("end", () => {
      if (special === "hold") return;
      if (special?.midway) return res.end();
      if (special) return answer(res, special.status, special.code);
      const name = decodeURIComponent(new URL(req.url, "http://x").pathname.split("/").pop());
      if (req.headers["if-none-match"] === "*" && blobs.has(name)) return answer(res, 412, "ConditionNotMet");
      blobs.set(name, Buffer.concat(chunks));
      answer(res, 201);
    });
    if (expectsContinue && !silent) {
      if (!lateContinueMs) return sayContinue();
      // Read nothing until the late 100, so the body that starts after the wait is still
      // going in when it comes.
      req.pause();
      setTimeout(() => {
        sayContinue();
        req.resume();
      }, lateContinueMs);
    }
  }
  await listenOn(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    blobs,
    requests,
    // What the uploader calls in place of https.request: the same request, sent here.
    request: (url, options, callback) => http.request(url.replace("https://acct.blob.core.windows.net", base), options, callback),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function uploaderFor(t, server = {}, options = {}) {
  const storage = await blobServer(server);
  t.after(storage.close);
  const { fetch, asked } = identity(options.token);
  const upload = makeBlobUploader({
    containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch, request: storage.request, ...options,
  });
  return { upload, storage, asked };
}

// sqlite.backup arrived in Node 22.16; without it the copy is VACUUM INTO (see snapshot).
const hasBackup = typeof sqlite.backup === "function";
// Skipped on a developer's older Node, which takes the VACUUM INTO path production never
// does; never skipped in CI (GitHub Actions sets CI), where a Node without sqlite.backup
// must fail these tests, not pass by skipping them.
const needsBackup = hasBackup || process.env.CI ? {} : { skip: `Node ${process.version} has no sqlite.backup (22.16 and later)` };

// What every failure caused by another connection or process tells the person to do.
const CLOSE_IT = "Close it (a sqlite3 shell open on the live database file, for example); the next backup is tried in an hour.";

test("CI tests the copy production makes (sqlite.backup)", { skip: process.env.CI ? false : "outside CI" }, () => {
  assert.ok(hasBackup, `CI's Node ${process.version} has no sqlite.backup, so the stepped copy is not tested; it needs Node 22.16 or later`);
});

/**
 * A stand-in database for the VACUUM INTO path (`backup: null`): its copy is whatever
 * `writeCopy(to)` writes, and it answers the pragmas the backup reads.
 */
function fakeDb(writeCopy) {
  const pragmas = { synchronous: 2, page_count: 1, freelist_count: 0, page_size: 4096 };
  return { prepare: () => ({ run: writeCopy, get: () => pragmas }), exec: () => {} };
}

function dbWithOneMeal() {
  const db = openDb(":memory:");
  db.exec(`
    INSERT INTO users (id, name, pass_hash) VALUES (1, 'Ann', 'x');
    INSERT INTO meals (id, user_id, day, title, source, thumb) VALUES (1, 1, '2026-11-30', 'Lunch', 'photo', x'ffd8ff');
    INSERT INTO meal_items (meal_id, position, name, calories, protein_g, carbs_g, fat_g) VALUES (1, 0, 'Toast', 120, 4, 20, 2);
    INSERT INTO weights (user_id, day, weight_lb) VALUES (1, '2026-11-30', 181.5);
  `);
  return db;
}

const HOUR = 60 * 60 * 1000;

test("a backup is a whole database that opens with everything in it", async () => {
  const db = dbWithOneMeal();
  const stored = [];
  const backups = makeBackups({
    db, tmpDir, log: () => {}, now: () => Date.UTC(2026, 11, 1, 2, 25, 32),
    // The uploader is handed the working copy as a file, which is gone once the backup ends.
    upload: async (name, file) => stored.push({ name, bytes: fs.readFileSync(file) }),
  });
  assert.equal(await backups.runOnce(), true);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].name, "calories-2026-12-01T02-25-32Z.db");

  // Restore it: write the bytes that were uploaded to a file and read the data back.
  const restored = path.join(tmpDir, "restored.db");
  fs.writeFileSync(restored, stored[0].bytes);
  const copy = new DatabaseSync(restored, { readOnly: true });
  assert.equal(copy.prepare("SELECT name FROM users").get().name, "Ann");
  assert.equal(copy.prepare("SELECT calories FROM meal_items").get().calories, 120);
  assert.deepEqual([...copy.prepare("SELECT thumb FROM meals").get().thumb], [0xff, 0xd8, 0xff], "photos come too");
  assert.equal(copy.prepare("SELECT weight_lb FROM weights").get().weight_lb, 181.5);
  copy.close();

  assert.deepEqual(fs.readdirSync(tmpDir), ["restored.db"], "the working copy is removed from the host");
});

test("backups taken at different moments never share a name", () => {
  assert.notEqual(backupName(new Date(Date.UTC(2026, 11, 1, 2, 25, 32))), backupName(new Date(Date.UTC(2026, 11, 1, 2, 25, 33))));
});

test("a damaged copy is refused, not uploaded", async () => {
  const file = path.join(tmpDir, "damaged.db");
  // A stand-in database whose copy comes out as something that is not a database.
  const broken = fakeDb((to) => fs.writeFileSync(to, "this is not a database ".repeat(200)));
  await assert.rejects(snapshot(broken, file, { backup: null }), /^Error: The check of the copy failed: file is not a database/);
  fs.rmSync(file);

  let uploads = 0;
  const backups = makeBackups({ db: broken, backup: null, tmpDir, log: () => {}, upload: async () => (uploads += 1) });
  assert.equal(await backups.runOnce(), false);
  assert.equal(uploads, 0);
  assert.match(backups.warning(), /not being backed up/);
});

/** A path for a check whose stand-in worker never opens it. */
const notDbYet = (dir) => path.join(dir, "unused.db");

/** A database file in DELETE journal mode, as on the live site, of about `mb` MB of photos. */
function bigDb(dir, mb) {
  const db = openDb(path.join(dir, "live.db"), "DELETE");
  db.exec("INSERT INTO users (id, name, pass_hash) VALUES (1, 'Ann', 'x'); CREATE TABLE test_writes (n INTEGER)");
  const add = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (1, '2026-11-30', ?, 'photo', ?)");
  const photo = Buffer.alloc(8192, 0xd8);
  db.exec("BEGIN");
  for (let i = 0; i < Math.round((mb * 1e6) / 8400); i++) add.run(`Meal ${i}`, photo);
  db.exec("COMMIT");
  return db;
}

test("the copy is taken in steps: the server keeps answering, reads and writes go on, and the writes are in the copy", needsBackup, async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "steps-"));
  const db = bigDb(dir, 24);
  const before = db.prepare("SELECT count(*) AS n FROM test_writes").get().n;
  // Each step's pages are synced before the next step (fs.fdatasyncSync on the same module
  // object backup.js calls), so the last step has little left to sync.
  const { fdatasyncSync, fsyncSync } = fs;
  let syncs = 0;
  let syncMs = 0; // spent in those syncs since the last look at the loop
  const timedSync = (real) => (fd) => {
    syncs += 1;
    const from = performance.now();
    try {
      return real(fd);
    } finally {
      syncMs += performance.now() - from;
    }
  };
  fs.fdatasyncSync = timedSync(fdatasyncSync);
  fs.fsyncSync = timedSync(fsyncSync);
  t.after(() => {
    fs.fdatasyncSync = fdatasyncSync;
    fs.fsyncSync = fsyncSync;
  });
  // The copy is opened for syncing and closed again: left open, each backup would keep a
  // whole copy's disk space after the copy is deleted, on the disk the plan's apps share.
  const realOpen = fs.openSync;
  const realClose = fs.closeSync;
  const open = new Set();
  let opens = 0;
  fs.openSync = (file, ...rest) => {
    const fd = realOpen(file, ...rest);
    if (path.basename(String(file)).startsWith("backup-")) {
      opens += 1;
      open.add(fd);
    }
    return fd;
  };
  fs.closeSync = (fd) => {
    open.delete(fd);
    return realClose(fd);
  };
  t.after(() => {
    fs.openSync = realOpen;
    fs.closeSync = realClose;
  });
  // The real sqlite.backup, counting its steps, the most pages one step copied, and the steps
  // after which the event loop went round before the next one ended: an immediate queued as a
  // step ends runs only if the loop is given back.
  let steps = 0;
  let mostPages = 0;
  let pagesCopied = 0;
  let pagesLeft = 0;
  let turns = 0;
  let turnsMissed = 0;
  const backup = (source, file, options) =>
    sqlite.backup(source, file, {
      ...options,
      progress: (progress) => {
        if (turns !== steps) turnsMissed += 1;
        turns = steps;
        steps += 1;
        const copied = progress.totalPages - progress.remainingPages;
        mostPages = Math.max(mostPages, copied - pagesCopied);
        pagesCopied = copied;
        pagesLeft = progress.remainingPages; // what the last step, which has no callback, copies
        options.progress(progress);
        setImmediate(() => (turns += 1));
      },
    });

  // The app's traffic, every 5 ms on the same connection. Between one tick and the next: the
  // processor time this thread used, which is judged, and the time that passed, which is only
  // reported, with how much of it went on the copy's syncs and on this test's own queries.
  const cpuUsage = process.threadCpuUsage ?? process.cpuUsage; // the whole process's, which is more, on a Node without the first
  const cpuMs = () => {
    const { user, system } = cpuUsage.call(process);
    return (user + system) / 1000;
  };
  const read = db.prepare("SELECT title FROM meals WHERE id = ?");
  const write = db.prepare("INSERT INTO test_writes (n) VALUES (?)");
  let reads = 0;
  let writes = 0;
  const errors = [];
  let mostCpu = 0;
  let worst = { held: 0, syncMs: 0, queryMs: 0 };
  let queryMs = 0;
  let last = performance.now();
  let lastCpu = cpuMs();
  const look = () => {
    const now = performance.now();
    const cpu = cpuMs();
    mostCpu = Math.max(mostCpu, cpu - lastCpu);
    if (now - last - 5 > worst.held) worst = { held: now - last - 5, syncMs, queryMs };
    last = now;
    lastCpu = cpu;
    syncMs = 0;
    queryMs = 0;
  };
  const traffic = setInterval(() => {
    look();
    const from = performance.now();
    try {
      read.get(1 + (reads % 1000));
      reads += 1;
      write.run(writes);
      writes += 1;
    } catch (err) {
      errors.push(err.message);
    }
    queryMs = performance.now() - from;
  }, 5);

  let inCopy = null;
  let integrity = null;
  const said = [];
  const backups = makeBackups({
    db, backup, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line),
    upload: async (name, file) => {
      // The copy is made and checked: what follows is this test's own work, not the backup's.
      look();
      clearInterval(traffic);
      const copy = new DatabaseSync(file, { readOnly: true });
      inCopy = copy.prepare("SELECT count(*) AS n FROM test_writes").get().n - before;
      integrity = copy.prepare("PRAGMA integrity_check").get().integrity_check;
      copy.close();
    },
  });
  const started = Date.now();
  const stored = await backups.runOnce();
  clearInterval(traffic);
  db.close();
  t.diagnostic(
    `${(fs.statSync(path.join(dir, "live.db")).size / 2 ** 20).toFixed(0)} MiB in ${Date.now() - started} ms, ${steps} steps; ` +
      `event loop held at most ${worst.held.toFixed(0)} ms (${worst.syncMs.toFixed(0)} in the copy's syncs, ${worst.queryMs.toFixed(0)} in this test's own queries), ` +
      `at most ${mostCpu.toFixed(0)} ms of processor time; ${reads} reads, ${writes} writes meanwhile, ${inCopy} of them in the copy`,
  );
  assert.equal(stored, true);
  assert.ok(steps > 10, `the copy was made in steps (${steps})`);
  assert.ok(mostPages <= 256 && pagesLeft <= 256, `no step copied more than 256 pages, 1 MiB (${mostPages}; ${pagesLeft} in the last)`);
  assert.equal(syncs, steps, "each step's pages were synced once, before the next step, and nothing else was");
  assert.equal(turnsMissed, 0, "the event loop went round between each step and the next");
  assert.deepEqual(errors, [], "no read or write failed while the copy was made");
  assert.ok(reads > 5 && writes > 5, `reads (${reads}) and writes (${writes}) went on during ${Date.now() - started} ms`);
  assert.ok(inCopy > 0, `writes made while the copy was taken are in it (${inCopy})`);
  assert.equal(integrity, "ok");
  assert.equal(opens, 1, "the copy was opened once for syncing");
  assert.equal(open.size, 0, "and closed again");
  // The line that shows on Azure whether pacing keeps each hold short.
  const copied = said.find((line) => line.startsWith("Backup copied "));
  assert.match(copied, /^Backup copied in (\d+) steps in \d+(\.\d)? s, longest sync \d+ ms, longest step \d+ ms; checked in \d+(\.\d)? s$/);
  assert.equal(Number(/in (\d+) steps/.exec(copied)[1]), steps + 1, "every step counted, the last (which has no callback) too");
  // How long the loop is held is the disk's doing as well as the code's: a step's sync, and each
  // write above, waits for the disk on this thread, and a disk that stalls holds the loop for as
  // long as it stalls. So that time is reported, not judged. What is judged is the code's part:
  // the work between two turns of the loop is one step of 1 MiB and one sync (above), and this
  // thread computes for no more than 250 ms, in processor time, which a slow disk or a machine
  // busy with other work does not add to. So a blocking wait in our own code that uses no processor
  // time (300 ms of Atomics.wait in a step, say) is not caught: by the clock it looks the same as a
  // disk that stalls.
  assert.ok(mostCpu < 250, `the event loop was held by at most ${mostCpu.toFixed(0)} ms of processor time (bound 250 ms)`);
});

test("a copy whose first step meets a write transaction is tried again, and lands with that write", needsBackup, async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "busy-"));
  const db = openDb(path.join(dir, "live.db"), "DELETE");
  db.exec("CREATE TABLE test_writes (n INTEGER)");
  let rows = null;
  let tries = 0;
  const refused = [];
  let metOpen = false;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line), retryMs: 300,
    backup: async (...args) => {
      tries += 1;
      if (tries === 1) metOpen = db.isTransaction;
      try {
        return await sqlite.backup(...args);
      } catch (err) {
        refused.push([err.code, err.errcode]);
        throw err;
      }
    },
    upload: async (name, file) => {
      const copy = new DatabaseSync(file, { readOnly: true });
      rows = copy.prepare("SELECT count(*) AS n FROM test_writes").get().n;
      copy.close();
    },
  });
  // A write transaction open when the copy starts, committed 150 ms later, before the retry.
  db.exec("BEGIN");
  db.prepare("INSERT INTO test_writes (n) VALUES (1)").run();
  setTimeout(() => db.exec("COMMIT"), 150);
  assert.equal(await backups.runOnce(), true, said.at(-1));
  assert.equal(metOpen, true, "the first try met the transaction");
  // Node either refuses that try, and the app makes a second (22.23.5), or tries the busy step again
  // itself, and there is no second try to make (26.15.1).
  assert.ok(refused.length <= 1, "the second try did not meet it");
  if (refused.length > 0) assert.deepEqual(refused, [["ERR_SQLITE_ERROR", 0]]);
  assert.equal(tries, refused.length + 1);
  assert.equal(rows, 1);
  // A database this small is copied in one step, and the log says so in the singular.
  assert.match(said.find((line) => line.startsWith("Backup copied ")), /^Backup copied in 1 step in /);
  db.close();
});

test("a copy that another connection writes to midway fails at once, loudly, not at its time limit or never", needsBackup, async () => {
  // SQLite starts an online backup again whenever another connection writes the database,
  // and Node tries a busy step again for ever: with nothing to stop it, this copy would end when
  // the writer stopped, and the backup with it. It fails at the first restart instead. The
  // write is made once, from the progress callback, so it lands between steps: the test does
  // not depend on how fast a step is.
  const dir = fs.mkdtempSync(path.join(tmpDir, "restarts-"));
  const db = bigDb(dir, 4);
  const other = new DatabaseSync(path.join(dir, "live.db"));
  let writes = 0;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line), upload: async () => {},
    backup: (source, file, options) =>
      sqlite.backup(source, file, {
        ...options,
        progress: (p) => {
          if (p.totalPages - p.remainingPages >= 512 && writes === 0) {
            other.prepare("INSERT INTO test_writes (n) VALUES (1)").run();
            writes += 1;
          }
          options.progress(p);
        },
      }),
  });
  const stored = await backups.runOnce();
  other.close();
  db.close();
  assert.equal(stored, false);
  assert.equal(writes, 1);
  assert.equal(
    said.at(-1),
    "Backup FAILED: The copy could not be made: another connection or process wrote the database while it was being copied, so the copy started over (the app's own writes go into the copy). " +
      CLOSE_IT,
  );
});

/** Waits until no copy given up as stalled is left running, for ten seconds at the most. */
async function copiesEnded() {
  for (let tries = 0; copiesStillRunning() > 0 && tries < 1000; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(copiesStillRunning(), 0);
}

test("a copy kept from going on (the database held by another connection) fails after ten steps without progress, or at the limit when no step is reported", needsBackup, async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "held-"));
  const db = bigDb(dir, 4);
  // Without a busy timeout a held step comes back busy at once, and Node runs it again at once. It
  // reports each such step (22.23.5), and the tenth ends the copy; or it reports none (26.15.1), and
  // the limit on a copy that reports no step does.
  db.exec("PRAGMA busy_timeout = 0");
  const other = new DatabaseSync(path.join(dir, "live.db"));
  let held = false;
  let heldSteps = 0;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line), upload: async () => {},
    // Without the rule, the time limit would end it instead, with another message.
    copyTimeout: () => 5000,
    copyStallMs: 3000,
    backup: (source, file, options) =>
      sqlite.backup(source, file, {
        ...options,
        progress: (p) => {
          if (!held) {
            other.exec("BEGIN EXCLUSIVE");
            held = true;
          } else {
            heldSteps += 1;
          }
          options.progress(p);
        },
      }),
  });
  const stored = await backups.runOnce();
  const failure = said.find((line) => line.startsWith("Backup FAILED: "));
  const reported = heldSteps;
  other.exec("ROLLBACK");
  other.close();
  await copiesEnded();
  db.close();
  assert.equal(stored, false);
  assert.ok(reported === 0 || reported === 10, `${reported} held steps were reported`);
  assert.equal(
    failure,
    "Backup FAILED: The copy could not be made: it made no progress in " +
      (reported === 10
        ? "10 steps in a row: another connection or process is writing or holding the database. "
        : "3 s: another connection or process may be holding the database. ") +
      CLOSE_IT,
  );
  assert.deepEqual(fs.readdirSync(path.join(dir, "copies")), [], "the copy is removed once it has ended");
});

test("a copy that reports no step for its limit fails, no other starts until it has ended, and what it wrote is removed", async (t) => {
  // A stand-in for a Node that tries a busy step again without calling progress, on any Node.
  const dir = fs.mkdtempSync(path.join(tmpDir, "silent-"));
  const said = [];
  let release;
  const released = new Promise((resolve) => (release = resolve));
  t.after(release); // or a failure here would fail every backup after it
  let copies = 0;
  let ended = null;
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: dir, log: (line) => said.push(line), upload: async () => {}, copyStallMs: 200,
    backup: async (source, file, { progress }) => {
      copies += 1;
      source.prepare("VACUUM INTO ?").run(file);
      if (copies > 1) return;
      progress({ totalPages: 3, remainingPages: 2 });
      await released;
      fs.writeFileSync(file, "written after the copy was given up");
      try {
        progress({ totalPages: 3, remainingPages: 1 });
      } catch (err) {
        ended = err;
        throw err;
      }
    },
  });
  assert.equal(await backups.runOnce(), false);
  assert.equal(
    said.at(-1),
    `Backup FAILED: The copy could not be made: it made no progress in 0.2 s: another connection or process may be holding the database. ${CLOSE_IT}`,
  );
  assert.equal(copiesStillRunning(), 1);
  assert.equal(await backups.runOnce(), false);
  assert.match(said.at(-1), /^Backup FAILED: An earlier copy, given up because it made no progress, has not ended, so no copy was made: /);
  assert.equal(copies, 1, "no other copy was started");
  release();
  await copiesEnded();
  assert.equal(ended?.message, "This copy was given up.", "it ends at the next step it reports");
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(await backups.runOnce(), true, said.at(-1));
});

test("a copy that never reports a step fails at the limit too, and one done after that is removed, not uploaded, and lets the next start", async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "one-step-"));
  const said = [];
  let uploads = 0;
  let release;
  const released = new Promise((resolve) => (release = resolve));
  t.after(release); // or a failure here would fail every backup after it
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: dir, log: (line) => said.push(line), upload: async () => (uploads += 1), copyStallMs: 200,
    backup: async (source, file) => {
      await released;
      source.prepare("VACUUM INTO ?").run(file);
    },
  });
  assert.equal(await backups.runOnce(), false);
  assert.equal(
    said.at(-1),
    `Backup FAILED: The copy could not be made: it made no progress in 0.2 s: another connection or process may be holding the database. ${CLOSE_IT}`,
  );
  assert.equal(copiesStillRunning(), 1);
  release();
  await copiesEnded();
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(uploads, 0);
  assert.equal(await backups.runOnce(), true, said.at(-1));
  assert.equal(uploads, 1);
});

test("the limit on a step ends with the copy: a check and an upload that take longer than it keep their file, and the backup is stored", async () => {
  const said = [];
  const there = [];
  const slowly = async (file) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    there.push(fs.existsSync(file));
  };
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: fs.mkdtempSync(path.join(tmpDir, "slow-upload-")), log: (line) => said.push(line), copyStallMs: 200,
    backup: async (source, file) => source.prepare("VACUUM INTO ?").run(file),
    check: slowly,
    upload: (name, file) => slowly(file),
  });
  assert.equal(await backups.runOnce(), true, said.at(-1));
  assert.deepEqual(there, [true, true], "the copy is still there at the end of the check, and of the upload");
});

test("a copy that keeps reporting steps is stored, though all of it takes longer than the limit on one step", async () => {
  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: fs.mkdtempSync(path.join(tmpDir, "steady-")), log: (line) => said.push(line), upload: async () => {}, copyStallMs: 1000,
    backup: async (source, file, { progress }) => {
      source.prepare("VACUUM INTO ?").run(file);
      progress({ totalPages: 7, remainingPages: 7 }); // the limit counts from here, however long that write took
      for (let copied = 1; copied <= 6; copied += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        progress({ totalPages: 7, remainingPages: 7 - copied });
      }
    },
  });
  assert.equal(await backups.runOnce(), true, said.at(-1));
});

test("steps without progress spread through a long copy do not fail it; only ten in a row do", async () => {
  // A step that meets one of the app's own transactions makes no progress, so a long copy has
  // many such steps, never (measured) two in a row. A count that never started again at a step
  // with progress would reach ten and fail a good backup. This stand-in writes a real copy, then
  // reports 30 steps, every other one without progress: 15 of them, never two in a row.
  const said = [];
  let stored = false;
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: fs.mkdtempSync(path.join(tmpDir, "stalls-")), log: (line) => said.push(line),
    upload: async () => {
      stored = true;
    },
    backup: async (source, file, { progress }) => {
      source.prepare("VACUUM INTO ?").run(file);
      for (let copied = 1; copied <= 15; copied += 1) {
        progress({ totalPages: 16, remainingPages: 16 - copied });
        progress({ totalPages: 16, remainingPages: 16 - copied });
      }
    },
  });
  assert.equal(await backups.runOnce(), true, said.at(-1));
  assert.equal(stored, true);
  assert.match(said.find((line) => line.startsWith("Backup copied ")), /^Backup copied in 31 steps /);
});

test("a database another connection holds when a backup starts fails with that reason and what to do, not a bare 'database is locked'", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "held-at-start-"));
  const db = openDb(path.join(dir, "live.db"), "DELETE");
  // The live connection waits 5 s first (its busy timeout); this one gives up at once.
  db.exec("PRAGMA busy_timeout = 0");
  const other = new DatabaseSync(path.join(dir, "live.db"));
  other.exec("BEGIN EXCLUSIVE");
  let copies = 0;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line), upload: async () => {},
    backup: async () => {
      copies += 1;
    },
  });
  const stored = await backups.runOnce();
  other.exec("ROLLBACK");
  other.close();
  db.close();
  assert.equal(stored, false);
  assert.equal(copies, 0, "no copy was started");
  assert.equal(
    said.at(-1),
    `Backup FAILED: The database could not be read to size the copy (database is locked): another connection or process holds it. ${CLOSE_IT}`,
  );
});

test("a copy slower than its time limit fails at the limit, loudly", needsBackup, async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "slow-copy-"));
  const db = bigDb(dir, 2);
  const said = [];
  // A limit of nothing: the copy is past it at its first progress callback, however fast.
  const backups = makeBackups({ db, tmpDir: path.join(dir, "copies"), log: (line) => said.push(line), upload: async () => {}, copyTimeout: () => 0 });
  assert.equal(await backups.runOnce(), false);
  db.close();
  assert.match(said.at(-1), /^Backup FAILED: The copy could not be made: it was not done in the 0 s allowed \(2 steps\)$/);
});

test("a copy refused as busy is made again, and stored", async () => {
  // Refused by a stand-in, so that the app's own second try is tested on a Node that never refuses.
  let tries = 0;
  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: fs.mkdtempSync(path.join(tmpDir, "busy-once-")), log: (line) => said.push(line), upload: async () => {}, retryMs: 10,
    backup: async (source, file) => {
      tries += 1;
      if (tries === 1) throw Object.assign(new Error("not an error"), { code: "ERR_SQLITE_ERROR", errcode: 0 });
      source.prepare("VACUUM INTO ?").run(file);
    },
  });
  assert.equal(await backups.runOnce(), true, said.at(-1));
  assert.equal(tries, 2);
});

test("a copy that stays busy fails loudly after three tries; any other failure at once", async () => {
  const db = dbWithOneMeal();
  const busy = Object.assign(new Error("not an error"), { code: "ERR_SQLITE_ERROR", errcode: 0 });
  let tries = 0;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: fs.mkdtempSync(path.join(tmpDir, "stays-busy-")), log: (line) => said.push(line), upload: async () => {}, retryMs: 10,
    backup: async () => {
      tries += 1;
      throw busy;
    },
  });
  assert.equal(await backups.runOnce(), false);
  assert.equal(tries, 3);
  assert.equal(said.at(-1), "Backup FAILED: The copy could not be made: the database was busy with a write on 3 tries.");

  tries = 0;
  const broken = makeBackups({
    db, tmpDir: fs.mkdtempSync(path.join(tmpDir, "copy-fails-")), log: (line) => said.push(line), upload: async () => {},
    backup: async () => {
      tries += 1;
      throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 10 });
    },
  });
  assert.equal(await broken.runOnce(), false);
  assert.equal(tries, 1);
  assert.equal(said.at(-1), "Backup FAILED: The copy could not be made: disk I/O error");
});

test("the check runs in a worker that has ended when it answers; one that fails or runs out of time fails the backup, and the server lives", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "check-"));
  const good = path.join(dir, "good.db");
  const made = new DatabaseSync(good);
  made.exec("CREATE TABLE t (x); INSERT INTO t VALUES (1)");
  made.close();
  let ended = false;
  await checkCopy(good, { onWorker: (worker) => worker.on("exit", () => (ended = true)) });
  assert.ok(ended, "no worker is left running");
  fs.rmSync(good); // and the copy is not held open

  // A worker that says "ok" and lingers: the answer waits for it to end.
  const lingers = path.join(dir, "lingers.mjs");
  fs.writeFileSync(lingers, 'import { parentPort } from "node:worker_threads";\nparentPort.postMessage(["ok"]);\nsetTimeout(() => {}, 300);\n');
  let lingered = false;
  await checkCopy(notDbYet(dir), { script: pathToFileURL(lingers), onWorker: (worker) => worker.on("exit", () => (lingered = true)) });
  assert.ok(lingered, "the check answered only once its worker had ended");

  const notDb = path.join(dir, "not.db");
  fs.writeFileSync(notDb, "this is not a database ".repeat(200));
  await assert.rejects(checkCopy(notDb), /^Error: The check of the copy failed: file is not a database/);

  // A check that never ends is a failure at the time limit, not a hang, and its worker is ended.
  const hang = path.join(dir, "hang.mjs");
  fs.writeFileSync(hang, "for (;;) {}\n");
  let worker = null;
  const started = Date.now();
  await assert.rejects(
    checkCopy(notDb, { timeoutMs: 200, script: pathToFileURL(hang), onWorker: (w) => (worker = w) }),
    /^Error: The check of the copy took longer than 0 s\.$/,
  );
  assert.ok(Date.now() - started < 2000, "the answer came at the time limit");
  await once(worker, "exit", { signal: AbortSignal.timeout(2000) });
});

test("a check that answers in the wrong shape, or outgrows its memory, fails the backup, and the server lives", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "odd-check-"));
  const script = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `import { parentPort } from "node:worker_threads";\n${body}\n`);
    return pathToFileURL(file);
  };
  // "ok", not ["ok"]: joining it would throw inside the worker's exit listener and end the server.
  await assert.rejects(checkCopy(notDbYet(dir), { script: script("string.mjs", 'parentPort.postMessage("ok");') }), /^Error: The check of the copy answered in a form it never should\.$/);
  await assert.rejects(checkCopy(notDbYet(dir), { script: script("number.mjs", "parentPort.postMessage([1]);") }), /answered in a form it never should/);
  // Far more than the worker's 16 MB of heap: without the limit this would answer "ok".
  const greedy = script("greedy.mjs", "const kept = [];\nfor (let i = 0; i < 64; i++) kept.push(new Array(1 << 18).fill(i));\nparentPort.postMessage(['ok']);");
  await assert.rejects(checkCopy(notDbYet(dir), { script: greedy }), /^Error: The check of the copy failed: .*memory limit/);
});

test("while a check stuck past its time limit still runs, no backup starts another", async () => {
  // terminate() cannot stop a thread inside a native call (here a child process it waits for;
  // in life, SQLite), and the host has one core: a second check beside it would compete for it.
  const dir = fs.mkdtempSync(path.join(tmpDir, "stuck-check-"));
  const stuck = path.join(dir, "stuck.mjs");
  fs.writeFileSync(stuck, 'import { execFileSync } from "node:child_process";\nexecFileSync(process.execPath, ["-e", "setTimeout(() => {}, 600)"]);\n');
  let worker = null;
  await assert.rejects(checkCopy(notDbYet(dir), { timeoutMs: 100, script: pathToFileURL(stuck), onWorker: (w) => (worker = w) }), /took longer than/);
  assert.equal(checksStillRunning(), 1);
  const said = [];
  let copies = 0;
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: dir, log: (line) => said.push(line), upload: async () => {},
    backup: async () => (copies += 1),
  });
  assert.equal(await backups.runOnce(), false);
  assert.equal(said.at(-1), "Backup FAILED: The check of an earlier copy is still running past its time limit, so no copy was made.");
  assert.equal(copies, 0);
  await once(worker, "exit", { signal: AbortSignal.timeout(5000) });
  assert.equal(checksStillRunning(), 0, "once it ends, backups go on");
});

test("the copy's journal files go with it", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "journal-"));
  let copy = null;
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: dir, log: () => {},
    upload: async (name, file) => {
      copy = file;
      for (const suffix of ["-journal", "-wal", "-shm"]) fs.writeFileSync(`${file}${suffix}`, "x");
    },
  });
  assert.equal(await backups.runOnce(), true);
  assert.ok(copy);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("a database whose copy could not be uploaded is refused before any copy is made", async () => {
  const db = dbWithOneMeal();
  const dir = fs.mkdtempSync(path.join(tmpDir, "too-big-"));
  let copies = 0;
  const said = [];
  const backups = makeBackups({
    db, tmpDir: dir, maxBytes: 1000, log: (line) => said.push(line), upload: async () => {},
    backup: async () => (copies += 1),
  });
  assert.equal(await backups.runOnce(), false);
  assert.equal(copies, 0);
  assert.match(said.at(-1), /^Backup FAILED: The database's copy would be \d+ bytes, more than the 1000 that one upload to Blob Storage can carry, so none was made\.$/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("the size a copy will have is known before it is made", needsBackup, async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "size-"));
  const db = bigDb(dir, 2);
  db.exec("DELETE FROM meals WHERE id % 2 = 0"); // free pages: the backup copies them, VACUUM INTO does not
  const copy = path.join(dir, "copy.db");
  await sqlite.backup(db, copy);
  assert.equal(copySize(db, { inSteps: true }), fs.statSync(copy).size);
  assert.ok(copySize(db, { inSteps: false }) < copySize(db, { inSteps: true }));
  db.close();
});

test("without sqlite.backup, the copy is VACUUM INTO with the copy's sync skipped and the setting put back", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "vacuum-"));
  const db = bigDb(dir, 2);
  const synchronous = () => db.prepare("PRAGMA synchronous").get().synchronous;
  const before = synchronous();
  // What the connection's setting is at the moment VACUUM INTO runs.
  const prepare = db.prepare.bind(db);
  let duringCopy = null;
  db.prepare = (sql) => {
    if (sql.startsWith("VACUUM INTO")) duringCopy = prepare("PRAGMA synchronous").get().synchronous;
    return prepare(sql);
  };
  let seen = null;
  const backups = makeBackups({
    db, backup: null, tmpDir: path.join(dir, "copies"), log: () => {},
    upload: async (name, file) => {
      const copy = new DatabaseSync(file, { readOnly: true });
      seen = copy.prepare("SELECT count(*) AS n FROM meals").get().n;
      copy.close();
    },
  });
  assert.equal(await backups.runOnce(), true);
  assert.equal(seen, db.prepare("SELECT count(*) AS n FROM meals").get().n);
  assert.equal(duringCopy, 0, "the copy is written without being synced");
  assert.equal(synchronous(), before, "the app's connection syncs its own writes as before");
  db.close();
});

test("a copy of a database in WAL mode comes out in rollback-journal mode, as the restore steps expect", async () => {
  for (const backup of hasBackup ? [sqlite.backup, null] : [null]) {
    const dir = fs.mkdtempSync(path.join(tmpDir, "wal-"));
    const db = openDb(path.join(dir, "live.db"), "WAL");
    db.exec("INSERT INTO users (id, name, pass_hash) VALUES (1, 'Ann', 'x')");
    let header = null;
    const backups = makeBackups({
      db, backup, tmpDir: path.join(dir, "copies"), log: () => {},
      // Bytes 18 and 19 of a database file: 1 and 1 for a rollback journal, 2 and 2 for WAL.
      upload: async (name, file) => (header = [...fs.readFileSync(file).subarray(18, 20)]),
    });
    assert.equal(await backups.runOnce(), true);
    assert.deepEqual(header, [1, 1], backup ? "in steps" : "with VACUUM INTO");
    db.close();
  }
});

test("a copy of anything but an open database is refused, not handed to sqlite.backup (which crashes on it)", needsBackup, async () => {
  const file = path.join(fs.mkdtempSync(path.join(tmpDir, "not-a-db-")), "copy.db");
  const refused = /^TypeError: The database to copy is not an open DatabaseSync\.$/;
  // Each of these passes `instanceof DatabaseSync` but one, and sqlite.backup() ends the
  // process on the first three (a segfault or a V8 fatal error), so a miss here kills the test run.
  const real = new DatabaseSync(":memory:");
  await assert.rejects(snapshot(new Proxy(real, {}), file), refused, "a Proxy around a real connection");
  await assert.rejects(snapshot(Object.create(sqlite.DatabaseSync.prototype), file), refused, "an object made from the prototype");
  await assert.rejects(snapshot(fakeDb(() => {}), file), refused, "a stand-in");
  real.close();
  await assert.rejects(snapshot(real, file), refused, "a closed connection");
});

test("an admin is warned when backups fail or go stale, and not while they are healthy", async () => {
  let clock = Date.UTC(2026, 11, 1, 2, 0, 0);
  let fail = null;
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir, log: () => {}, now: () => clock,
    upload: async () => {
      if (fail) throw new Error(fail);
    },
  });
  assert.equal(backups.warning(), null, "nothing to say in the minute before the first backup");

  fail = "Blob storage refused the backup (HTTP 403, AuthorizationPermissionMismatch).";
  assert.equal(await backups.runOnce(), false, "a failure is reported, never thrown");
  assert.match(backups.warning(), /No backup has been stored since the server started on 2026-12-01 02:00 UTC/);
  assert.match(backups.warning(), /HTTP 403, AuthorizationPermissionMismatch/, "it says why");

  fail = null;
  clock += HOUR;
  assert.equal(await backups.runOnce(), true);
  assert.equal(backups.warning(), null, "one that works clears the warning");

  clock += 25 * HOUR;
  assert.equal(backups.warning(), null, "a day-old backup is still fine");
  clock += 2 * HOUR;
  assert.match(backups.warning(), /The last backup was stored on 2026-12-01 03:00 UTC/, "27 hours old is not");
});

test("a server whose backups never run at all is noticed too", () => {
  let clock = 0;
  const backups = makeBackups({ db: null, upload: null, now: () => clock, log: () => {}, tmpDir: fs.mkdtempSync(path.join(tmpDir, "never-")) });
  clock = 2 * HOUR - 1;
  assert.equal(backups.warning(), null);
  clock = 2 * HOUR;
  assert.match(backups.warning(), /No backup has been stored/);
});

test("a backup is one Put Blob: signed in, create-only, with its exact length and never chunked", async (t) => {
  const storage = await blobServer();
  t.after(storage.close);
  const { fetch, asked } = identity();
  const upload = makeBlobUploader({
    containerUrl: `${CONTAINER}/`, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch, request: storage.request,
  });
  const file = fileOf(70_000);
  await upload("calories-2026-12-01T02-25-32Z.db", file);

  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, "http://identity.test/token?resource=https%3A%2F%2Fstorage.azure.com%2F&api-version=2019-08-01");
  assert.equal(asked[0].headers["X-IDENTITY-HEADER"], "hdr");

  assert.equal(storage.requests.length, 1, "one request carries the whole backup");
  const [put] = storage.requests;
  assert.equal(put.method, "PUT");
  assert.equal(put.url, "/db/calories-2026-12-01T02-25-32Z.db");
  assert.equal(put.headers.authorization, "Bearer tok-123");
  assert.equal(put.headers["x-ms-version"], "2023-11-03");
  assert.equal(put.headers["x-ms-blob-type"], "BlockBlob");
  assert.equal(put.headers["content-type"], "application/vnd.sqlite3");
  assert.equal(put.headers["if-none-match"], "*", "it asks to store only if no blob has the name");
  assert.equal(put.headers["content-length"], "70000", "Put Blob needs the exact length");
  assert.equal(put.headers["transfer-encoding"], undefined, "and refuses a chunked body");
  assert.equal(put.headers.expect, "100-continue", "the body waits for the go-ahead");
  assert.equal(put.continued, true);
  assert.deepEqual(storage.blobs.get("calories-2026-12-01T02-25-32Z.db"), fs.readFileSync(file));
});

test("a server that never says 100 Continue still gets the body, after a short wait", async (t) => {
  // Were the body never sent, the stall limit would end this in 5 s with another message.
  const { upload, storage } = await uploaderFor(t, { silent: true }, { continueWaitMs: 50, stallMs: 5_000 });
  const file = fileOf(5000);
  await upload("a.db", file);
  assert.equal(storage.requests[0].continued, false);
  assert.deepEqual(storage.blobs.get("a.db"), fs.readFileSync(file));
});

test("a real backup sent over HTTP comes back whole", async (t) => {
  const { upload, storage } = await uploaderFor(t);
  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), upload, tmpDir: fs.mkdtempSync(path.join(tmpDir, "whole-")), log: (line) => said.push(line),
    now: () => Date.UTC(2026, 11, 1, 2, 25, 32),
  });
  assert.equal(await backups.runOnce(), true);
  assert.match(said.at(-1), /^Backup stored: calories-2026-12-01T02-25-32Z\.db \(\d+ bytes in \d+\.\d s\)$/);

  const restored = path.join(fs.mkdtempSync(path.join(tmpDir, "restore-")), "calories.db");
  fs.writeFileSync(restored, storage.blobs.get("calories-2026-12-01T02-25-32Z.db"));
  const copy = new DatabaseSync(restored, { readOnly: true });
  assert.equal(copy.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(copy.prepare("SELECT name FROM users").get().name, "Ann");
  assert.deepEqual([...copy.prepare("SELECT thumb FROM meals").get().thumb], [0xff, 0xd8, 0xff]);
  copy.close();
});

test("the copy is never read whole into memory", () => {
  // It is streamed from disk (fs.createReadStream); nothing in the backup reads a file whole.
  const source = fs.readFileSync(new URL("../server/backup.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /readFile/);
  assert.match(source, /createReadStream\(file\)/);
});

test("a refusal names the reason and never the sign-in, and is not tried again", async (t) => {
  const { upload, storage } = await uploaderFor(t, { respond: () => ({ status: 403, code: "AuthorizationPermissionMismatch" }) }, { token: "tok-SECRET" });
  await assert.rejects(upload("a.db", fileOf(3)), (err) => {
    assert.equal(err.message, "Blob storage refused the backup (HTTP 403, AuthorizationPermissionMismatch).");
    assert.doesNotMatch(err.message, /tok-SECRET|hdr/);
    return true;
  });

  // A busy answer too: the next try is the next backup, an hour later, under a new name.
  const busy = await uploaderFor(t, { respond: () => ({ status: 503, code: "ServerBusy" }) });
  await assert.rejects(busy.upload("a.db", fileOf(3)), /^Error: Blob storage refused the backup \(HTTP 503, ServerBusy\)\.$/);
  assert.equal(busy.storage.requests.length, 1, "one request, no second try");
  assert.equal(storage.requests.length, 1);

  // Put Blob answers 201 Created when it stores a blob; any other answer is not a backup.
  const odd = await uploaderFor(t, { respond: () => ({ status: 200 }) });
  await assert.rejects(odd.upload("a.db", fileOf(3)), /^Error: Blob storage refused the backup \(HTTP 200\)\.$/);
});

test("a refusal in place of 100 Continue is reported as the refusal, and no byte of the file is sent", async (t) => {
  const { upload, storage } = await uploaderFor(t, { respond: () => ({ status: 403, code: "AuthorizationPermissionMismatch", early: true }) });
  const opened = watchReads(t);
  // Without the wait for 100 Continue, a server that refuses and hangs up while a big body is
  // still coming in resets the connection, and the refusal is lost in "read ECONNRESET".
  await assert.rejects(upload("a.db", emptyFileOf(32 * 1024 * 1024)), /^Error: Blob storage refused the backup \(HTTP 403, AuthorizationPermissionMismatch\)\.$/);
  assert.equal(storage.requests[0].bytes, 0);
  assert.equal(opened.length, 0, "the copy is not even opened");
});

test("a backup is never written over a blob of the same name", async (t) => {
  const { upload, storage } = await uploaderFor(t, { existing: { "a.db": "an older backup" } });
  // Microsoft documents 412 for an unmet If-None-Match on a write; any answer but 201 fails.
  await assert.rejects(upload("a.db", fileOf(10)), /^Error: Blob storage refused the backup \(HTTP 412, ConditionNotMet\)\.$/);
  assert.equal(String(storage.blobs.get("a.db")), "an older backup");
});

test("a 100 Continue that comes after the wait does not send the file twice: what is stored is the file", async (t) => {
  // The wait (50 ms) starts the body; the server reads nothing until its 100 at 300 ms, so
  // the 100 comes while the body is still going in.
  const { upload, storage } = await uploaderFor(t, { lateContinueMs: 300 }, { continueWaitMs: 50 });
  const opened = watchReads(t);
  const file = fileOf(32 * 1024 * 1024);
  await upload("a.db", file);
  assert.equal(storage.requests[0].continued, true);
  assert.equal(opened.length, 1, "the copy is opened, and sent, once");
  assert.ok(storage.blobs.get("a.db").equals(fs.readFileSync(file)), "the stored bytes are the file's");
});

test("a refusal partway through the body is reported, and the copy is closed", async (t) => {
  const { upload } = await uploaderFor(t, { respond: () => ({ status: 503, code: "ServerBusy", midway: true }) });
  const opened = watchReads(t);
  await assert.rejects(upload("a.db", emptyFileOf(32 * 1024 * 1024)), /^Error: Blob storage refused the backup \(HTTP 503, ServerBusy\)\.$/);
  assert.equal(opened.length, 1);
  // Left open, each refusal would hold a whole copy's disk space after the copy is deleted.
  await closedWithin(opened[0]);
});

test("a copy that cannot be read fails the backup, and the server lives on", async (t) => {
  const { upload } = await uploaderFor(t);
  const opened = watchReads(t, () => new Readable({
    read() {
      this.destroy(Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }));
    },
  }));
  // Unheard, the stream's error would end the whole process, not just this backup.
  await assert.rejects(upload("a.db", fileOf(1000)), /^Error: Blob storage did not take the backup: the copy could not be read: EIO: i\/o error, read\.$/);
  assert.equal(opened.length, 1);
});

test("a copy whose length changes while it is sent, shorter or longer, fails the backup and does not crash the server", async (t) => {
  const changes = {
    shorter: (file) => fs.truncateSync(file, 500_000),
    // Longer must fail too, not be cut to the length measured and stored as if whole.
    longer: (file) => fs.appendFileSync(file, Buffer.alloc(500_000, 1)),
  };
  for (const [how, change] of Object.entries(changes)) {
    const storage = await blobServer();
    t.after(storage.close);
    const file = fileOf(1_000_000);
    // The sign-in falls between measuring the copy and reading it: change it then.
    const fetch = async () => {
      change(file);
      return Response.json({ access_token: "tok-123" });
    };
    const upload = makeBlobUploader({
      containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch, request: storage.request,
      stallMs: 1000, timeoutMs: () => 2000,
    });
    await assert.rejects(
      upload("a.db", file),
      /^Error: Blob storage did not take the backup: the copy did not match its Content-Length \(ERR_HTTP_CONTENT_LENGTH_MISMATCH\)\.$/,
      how,
    );
    assert.equal(storage.blobs.size, 0, how);
  }
});

test("a 201 that comes before the body has been sent is not a stored backup", async (t) => {
  const refused = /^Error: Blob storage answered 201 before all 1000000 bytes had been sent, so the backup is not counted as stored\.$/;
  // Straight after the headers, in place of "100 Continue".
  const { upload } = await uploaderFor(t, { respond: () => ({ status: 201, early: true }) });
  await assert.rejects(upload("a.db", fileOf(1_000_000)), refused);
  // "100 Continue" and then 201 at once, before any of the body.
  const hasty = await uploaderFor(t, { respond: () => ({ status: 201, continueThen: true }) });
  await assert.rejects(hasty.upload("a.db", fileOf(1_000_000)), refused);
  // One byte is not no bytes: only an empty body is whole before it starts.
  await assert.rejects(upload("a.db", fileOf(1)), /^Error: Blob storage answered 201 before all 1 byte had been sent, so the backup is not counted as stored\.$/);
});

test("a 201 that comes the moment the last byte arrives is a stored backup, however late the file's end is noticed (#156)", async (t) => {
  // The stand-in answers 201 as soon as the whole body is in. The copy's read stream gives
  // every byte at once but reports its end 300 ms later, as a busy threadpool can. A rule that
  // waited for that end, or for the request's "finish", refused this stored backup every time.
  const { upload, storage } = await uploaderFor(t);
  const file = fileOf(200_000);
  const bytes = fs.readFileSync(file);
  watchReads(t, () => {
    let given = false;
    return new Readable({
      read() {
        if (given) return;
        given = true;
        this.push(bytes);
        setTimeout(() => this.push(null), 300);
      },
    });
  });
  await upload("a.db", file);
  assert.ok(storage.blobs.get("a.db").equals(bytes));
});

test("a request that cannot even be made fails the backup and leaves nothing open", async (t) => {
  const opened = watchReads(t);
  const upload = makeBlobUploader({
    containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: identity().fetch,
    request: () => {
      throw new TypeError("Invalid URL");
    },
  });
  await assert.rejects(upload("a.db", fileOf(1000)), /^Error: Blob storage did not take the backup: Invalid URL\.$/);
  assert.equal(opened.length, 0, "the copy was never opened");
});

test("a host that cannot be found or reached is given up after the stall limit", async () => {
  const upload = makeBlobUploader({
    containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: identity().fetch, stallMs: 300, timeoutMs: () => 5000,
    // A name whose lookup never answers, so the socket never connects.
    request: (url, options, callback) =>
      http.request(url.replace("https://acct.blob.core.windows.net", "http://stall.test"), { ...options, lookup: () => {} }, callback),
  });
  const started = Date.now();
  await assert.rejects(upload("a.db", fileOf(10)), /^Error: Blob storage did not take the backup: no connection was made in 0\.3 s\.$/);
  assert.ok(Date.now() - started < 4000);

  // The body can start before the connection exists (the wait for "100 Continue" runs out), and
  // a copy of one 64 KiB chunk or less is then taken whole into the socket's buffer. Nothing
  // has left the machine, so the failure must not say the backup may have been stored.
  const early = makeBlobUploader({
    containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: identity().fetch, stallMs: 300, timeoutMs: () => 5000,
    continueWaitMs: 50,
    request: (url, options, callback) =>
      http.request(url.replace("https://acct.blob.core.windows.net", "http://stall.test"), { ...options, lookup: () => {} }, callback),
  });
  await assert.rejects(early("a.db", fileOf(60_000)), /^Error: Blob storage did not take the backup: no connection was made in 0\.3 s\.$/);
});

test("a copy of no bytes is stored, even when the server answers without asking for the body", async (t) => {
  // A database's copy is never empty (it has at least one page), but the uploader takes any
  // file. With Content-Length: 0 the stand-in answers 201 at once, skipping "100 Continue",
  // as RFC 9110 allows when there is no body; an empty body is whole before it starts.
  const { upload, storage } = await uploaderFor(t);
  await upload("empty.db", fileOf(0));
  assert.equal(storage.blobs.get("empty.db").length, 0);
});

test("copies left by a server killed partway through a backup are removed at start, and nothing else", () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "leftovers-"));
  const gone = goneId();
  const before = Math.floor(performance.timeOrigin) - 60_000;
  const removed = [
    `backup-${gone}-1764556800000.db`, `backup-${gone}-1764556800000.db-journal`,
    `backup-${gone}-1764556800000.db-wal`, `backup-${gone}-1764556800000.db-shm`, `backup-${process.pid}-${before}.db`,
  ];
  const kept = [
    `backup-${process.pid}-${Date.now() + 60_000}.db`, // this process's own, in use
    `backup-${process.ppid}-1764556800000.db`, // another server that is still running
    "calories.db", "backup-notes.txt", `backup-${gone}-1.db.bak`, `xbackup-${gone}-1.db`,
  ];
  // A process of another user's: it is running, though this one may not signal it (EPERM).
  const someoneElses = [1, 4].find((pid) => signalError(pid) === "EPERM");
  if (someoneElses) kept.push(`backup-${someoneElses}-1764556800000.db`);
  for (const name of [...removed, ...kept]) fs.writeFileSync(path.join(dir, name), "x".repeat(10));
  // Named like a copy but a folder: it cannot be removed, and must not stop the rest. Its
  // name sorts before the other old copies, so a sweep that stopped at it would leave them.
  const stuck = `backup-${gone}-1000000000000.db`;
  fs.mkdirSync(path.join(dir, stuck));
  fs.writeFileSync(path.join(dir, stuck, "inside"), "x");

  const said = [];
  makeBackups({ db: null, upload: null, tmpDir: dir, log: (line) => said.push(line) });
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, stuck].sort());
  assert.equal(
    said[0],
    `Backup: working copies are made in ${fs.realpathSync(dir)}, ` +
      (hasBackup ? "in steps (sqlite.backup)." : `with VACUUM INTO on the main thread (Node ${process.version} has no sqlite.backup).`),
  );
  const removals = said.filter((line) => line.startsWith("Backup: removed "));
  assert.equal(removals.length, removed.length);
  assert.match(removals[0], /^Backup: removed backup-\d+-\d+\.db(-journal|-wal|-shm)? \(10 bytes\), a copy left by a server that stopped partway through a backup\.$/);
  assert.equal(said.filter((line) => line.startsWith(`Backup: could not remove ${stuck}, an old copy: `)).length, 1);
});

test("the copies' folder is made again if it goes while the server runs, readable by this user alone", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(tmpDir, "folder-")), "copies");
  const backups = makeBackups({ db: dbWithOneMeal(), tmpDir: dir, log: () => {}, upload: async () => {} });
  // Windows has no such permission bits; the CI runs on Linux, where this is checked.
  const ownerOnly = () => process.platform === "win32" || (fs.statSync(dir).mode & 0o777) === 0o700;
  assert.ok(ownerOnly());
  fs.rmSync(dir, { recursive: true });
  assert.equal(await backups.runOnce(), true, "without the folder, VACUUM INTO fails: unable to open database");
  assert.ok(fs.existsSync(dir));
  assert.ok(ownerOnly());
});

test("a copies' folder inside the shared /home is said loudly, and old copies there are left alone", () => {
  const shared = fs.mkdtempSync(path.join(tmpDir, "home-"));
  const dir = path.join(shared, "copies");
  fs.mkdirSync(dir);
  const old = path.join(dir, `backup-${goneId()}-1764556800000.db`);
  fs.writeFileSync(old, "x");
  const said = [];
  makeBackups({ db: null, upload: null, tmpDir: dir, sharedDir: shared, log: (line) => said.push(line) });
  assert.ok(fs.existsSync(old), "another instance may be using it");
  assert.equal(said.length, 2);
  assert.match(said[1], /^WARNING: backup working copies are made in .+, inside .+, which every instance of the app shares\./);
});

/** A process id that no running process has. */
function goneId() {
  let pid = 4_000_000;
  while (signalError(pid) !== "ESRCH") pid += 4;
  return pid;
}

/** What signalling `pid` with 0 (asking only whether it exists) fails with, or null. */
function signalError(pid) {
  try {
    process.kill(pid, 0);
    return null;
  } catch (err) {
    return err.code;
  }
}

test("a connection on which nothing moves is given up after the stall limit, not the whole allowance, and closed", async (t) => {
  const storage = await blobServer({ respond: () => "pause" });
  t.after(storage.close);
  const made = [];
  const upload = makeBlobUploader({
    containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: identity().fetch, stallMs: 300, timeoutMs: () => 20_000,
    request: (...args) => {
      const req = storage.request(...args);
      made.push(req);
      return req;
    },
  });
  const opened = watchReads(t);
  // While the server takes nothing, the file must stop being read: what waits in the request
  // stays small, not the whole file in memory (which is what #80 was about).
  let mostWaiting = 0;
  const sampler = setInterval(() => {
    if (made[0]) mostWaiting = Math.max(mostWaiting, made[0].writableLength);
  }, 5);
  const started = Date.now();
  // Bigger than every buffer between here and the paused server, so the sending stops.
  await assert.rejects(upload("a.db", emptyFileOf(64 * 1024 * 1024)), /^Error: Blob storage did not take the backup: nothing moved on the connection for 0\.3 s\.$/);
  clearInterval(sampler);
  assert.ok(Date.now() - started < 10_000);
  assert.ok(mostWaiting < 1024 * 1024, `at most ${mostWaiting} bytes waited in the request`);
  // The connection is closed, not left open with the body half sent, and so is the copy.
  await closedWithin(made[0].socket);
  await closedWithin(opened[0]);
});

test("an upload with no answer in the time allowed fails, and says it may have been stored once every byte was sent", async (t) => {
  // The stall limit is longer than the time allowed, so only the time allowed can end this.
  const { upload, storage } = await uploaderFor(t, { respond: () => "hold" }, { timeoutMs: () => 1000, stallMs: 10_000 });
  await assert.rejects(
    upload("a.db", fileOf(1000)),
    /^Error: Blob storage did not take the backup: it was not done in the 1 s allowed\. All 1000 bytes had been sent, so it may have been stored anyway\.$/,
  );
  assert.equal(storage.requests[0].bytes, 1000);
});

test("the time allowed grows with the size of the backup", async (t) => {
  assert.equal(uploadTimeoutMs(0), 60_000);
  assert.equal(uploadTimeoutMs(315_000), 62_404, "today's database: about a minute");
  assert.equal(uploadTimeoutMs(8 * 1024 * 1024), 124_000, "8 MiB: a minute, plus 64 s at 1 Mbit/s");
  assert.equal(uploadTimeoutMs(PUT_BLOB_MAX_BYTES), 40_060_000, "the most one upload can carry: about 11 hours");

  const asked = [];
  const { upload } = await uploaderFor(t, {}, { timeoutMs: (bytes) => (asked.push(bytes), 60_000) });
  await upload("a.db", fileOf(12_345));
  assert.deepEqual(asked, [12_345], "the uploader asks for the time allowed for this file's size");
});

test("a backup bigger than one Put Blob can carry is refused before anything is sent", async (t) => {
  assert.equal(PUT_BLOB_MAX_BYTES, 5000 * 1024 * 1024, "5,000 MiB at storage version 2019-12-12 and later");
  const { upload, storage, asked } = await uploaderFor(t, {}, { maxBytes: 10 });
  await assert.rejects(upload("a.db", fileOf(11)), /^Error: The backup is 11 bytes, more than the 10 that one upload to Blob Storage can carry\.$/);
  await upload("b.db", fileOf(10));
  assert.equal(asked.length, 1, "the one that was too big did not even sign in");
  assert.equal(storage.requests.length, 1);

  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), upload: (await uploaderFor(t, {}, { maxBytes: 1000 })).upload,
    tmpDir: fs.mkdtempSync(path.join(tmpDir, "huge-")), log: (line) => said.push(line),
  });
  assert.equal(await backups.runOnce(), false);
  assert.match(said.at(-1), /^Backup FAILED: The backup is \d+ bytes, more than the 1000 that one upload to Blob Storage can carry\.$/);
});

test("a connection that cannot be made fails the backup with its reason", async () => {
  const closed = http.createServer();
  await listenOn(closed);
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: fs.mkdtempSync(path.join(tmpDir, "down-")), log: (line) => said.push(line),
    upload: makeBlobUploader({
      containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: identity().fetch,
      request: (url, options, callback) => http.request(url.replace("https://acct.blob.core.windows.net", `http://127.0.0.1:${port}`), options, callback),
    }),
  });
  assert.equal(await backups.runOnce(), false);
  assert.match(said.at(-1), /^Backup FAILED: Blob storage did not take the backup: connect ECONNREFUSED 127\.0\.0\.1:\d+\.$/);
  assert.match(backups.warning(), /did not take the backup: connect ECONNREFUSED/);
});

test("a storage sign-in that fails, or a host with no identity, fails the backup and sends nothing", async () => {
  let sent = 0;
  const request = () => {
    sent += 1;
    throw new Error("nothing should be sent");
  };
  const noToken = async () => new Response("no", { status: 400 });
  const refused = makeBlobUploader({ containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: noToken, request });
  await assert.rejects(refused("a.db", fileOf(3)), /refused a storage sign-in \(HTTP 400\)/);

  const empty = makeBlobUploader({ containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: async () => Response.json({}), request });
  await assert.rejects(empty("a.db", fileOf(3)), /sign-in came back empty/);

  const noIdentity = makeBlobUploader({ containerUrl: CONTAINER, fetch: noToken, request });
  await assert.rejects(noIdentity("a.db", fileOf(3)), /no managed identity/);
  assert.equal(sent, 0);
});

test("a container address that is not https, or is not a container, fails the backup and not the server", async () => {
  let asked = 0;
  const fetch = async () => (asked += 1);
  const request = () => (asked += 1);
  for (const bad of [
    "http://acct.blob.core.windows.net/db", "https://acct.blob.core.windows.net", "https://acct.blob.core.windows.net/db?sv=sas", "db",
    // The pattern alone let these through, and https.request then refused them.
    "https://acct.blob.core.windows.net:99999/backups", "https://user:pw@acct.blob.core.windows.net/backups",
  ]) {
    const upload = makeBlobUploader({ containerUrl: bad, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch, request });
    await assert.rejects(upload("a.db", fileOf(3)), /BACKUP_CONTAINER_URL must look like/, bad);
  }
  assert.equal(asked, 0, "nothing is sent anywhere");
});

test("a copy that opens but fails its integrity check is refused", async () => {
  // A real database whose index is declared over a different column than it was built on:
  // it opens and reads, and only the check finds that the index and the table disagree.
  const source = path.join(tmpDir, "holed-source.db");
  // Not defensive, or a Node that makes a connection so by default refuses the write to the schema.
  const made = new DatabaseSync(source, { defensive: false });
  made.exec("CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT, c TEXT); CREATE INDEX t_b ON t (b)");
  const add = made.prepare("INSERT INTO t (b, c) VALUES (?, ?)");
  for (let i = 0; i < 50; i++) add.run(`b${i}`, `c${50 - i}`);
  made.exec("PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = 'CREATE INDEX t_b ON t (c)' WHERE name = 't_b'");
  made.close();
  const holed = fs.readFileSync(source);
  const db = fakeDb((to) => fs.writeFileSync(to, holed));

  const file = path.join(tmpDir, "holed.db");
  await assert.rejects(snapshot(db, file, { backup: null }), /^Error: The copy failed its integrity check: /);
  fs.rmSync(file);

  let uploads = 0;
  const backups = makeBackups({ db, backup: null, tmpDir, log: () => {}, upload: async () => (uploads += 1) });
  assert.equal(await backups.runOnce(), false);
  assert.equal(uploads, 0);

  // Copied page for page, in steps, the damage comes along and the check finds it there too.
  if (hasBackup) {
    const live = new DatabaseSync(source);
    await assert.rejects(snapshot(live, file), /^Error: The copy failed its integrity check: /);
    live.close();
    fs.rmSync(file);
  }
  fs.rmSync(source);
});

test("a working copy that cannot be removed does not fail the backup or throw", async () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, "stuck-"));
  const said = [];
  const backups = makeBackups({
    db: dbWithOneMeal(), tmpDir: dir, log: (line) => said.push(line),
    // Swap the working copy for a folder with something in it, which a plain remove refuses.
    upload: async () => {
      const copy = path.join(dir, fs.readdirSync(dir)[0]);
      fs.rmSync(copy);
      fs.mkdirSync(copy);
      fs.writeFileSync(path.join(copy, "inside"), "x");
    },
  });
  assert.equal(await backups.runOnce(), true);
  assert.equal(backups.warning(), null);
  assert.ok(said.some((line) => /could not remove/.test(line)), "it is logged");
});

test("the next backup is a day after one that worked and an hour after one that failed, whatever happens", async () => {
  const results = [true, false, "throw", true];
  const waits = [];
  let next = null;
  let unrefs = 0;
  const setTimer = (fn, ms) => {
    waits.push(ms / HOUR);
    next = fn;
    return { unref: () => (unrefs += 1) };
  };
  const backups = {
    runOnce: async () => {
      const result = results.shift();
      if (result === "throw") throw new Error("boom");
      return result;
    },
  };
  scheduleBackups(backups, setTimer);
  for (let i = 0; i < 4; i++) await next();
  assert.deepEqual(waits, [1 / 60, 24, 1, 1, 24]);
  assert.equal(unrefs, 5, "no timer keeps the process alive");
});
