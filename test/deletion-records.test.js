import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { DELETION_RECORD_DAYS, deletionRecordName, makeDeletionRecords, makeRecordWriter, readDeletionRecordName } from "../server/backup.js";
import { deleteAccountRows, openDb } from "../server/db.js";

// The list of deleted accounts kept beside the backups (issue #258): each deletion queued in the
// database by the trigger users_deleted, in the deletion's own transaction, and stored from there
// as an empty blob whose name is the record (server/backup.js). Blob Storage is a stand-in on
// 127.0.0.1 and the managed identity a stub; neither Azure's real answers nor its lifecycle rule
// can be tested here. The script that reads the list back is tested in test/db.test.js.

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const CONTAINER = "https://acct.blob.core.windows.net/backups";
const IDENTITY = "http://169.254.130.5:8081/msi/token"; // never asked: the stub answers for it
const TOKEN = "tok-7c1e-not-a-real-token";
const START = Date.parse("2026-12-18T12:00:00Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const RECORD = /^deleted-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-id-(\d+)-[0-9a-f]{8}$/;

/**
 * The backups' container, in memory, behind the one call a record takes (Put Blob). `seen` lists
 * every request with what shapes it; `fault(req)` may answer for one with { status, code }.
 */
async function blobServer() {
  const blobs = new Map();
  const seen = [];
  const stand = { blobs, seen, fault: null };
  const server = http.createServer(async (req, res) => {
    let bytes = 0;
    for await (const c of req) bytes += c.length;
    const [container, raw] = new URL(req.url, "http://stand-in").pathname.split("/").filter(Boolean);
    const name = raw === undefined ? null : decodeURIComponent(raw);
    const h = req.headers;
    seen.push({
      method: req.method, container, name, bytes, length: h["content-length"], chunked: h["transfer-encoding"] ?? null,
      auth: h.authorization, version: h["x-ms-version"], date: h["x-ms-date"], type: h["x-ms-blob-type"], ifNoneMatch: h["if-none-match"],
    });
    const fail = (status, code) => {
      res.writeHead(status, code ? { "x-ms-error-code": code } : {});
      res.end(code ? `<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code></Error>` : "");
    };
    if (h.authorization !== `Bearer ${TOKEN}`) return fail(403, "AuthenticationFailed");
    const faulted = await stand.fault?.(req);
    if (faulted) return fail(faulted.status, faulted.code);
    if (container !== "backups") return fail(404, "ContainerNotFound");
    if (req.method !== "PUT") return fail(405);
    if (h["if-none-match"] === "*" && blobs.has(name)) return fail(409, "BlobAlreadyExists");
    blobs.set(name, bytes);
    res.writeHead(201);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  stand.base = `http://127.0.0.1:${server.address().port}`;
  stand.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return stand;
}

/** The fetch the writer is given: the identity answers with TOKEN, and the container's address goes to the stand-in. */
const standFetch = (stand, { signIn = null } = {}) => async (url, init) => {
  if (String(url).startsWith(IDENTITY)) {
    assert.equal(init.headers["X-IDENTITY-HEADER"], "hdr");
    return signIn ? signIn() : Response.json({ access_token: TOKEN, expires_on: String(Math.floor(Date.now() / 1000) + 3600) });
  }
  return fetch(String(url).replace("https://acct.blob.core.windows.net", stand.base), init);
};
const writerFor = (stand, options = {}, more = {}) =>
  makeRecordWriter({ containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: standFetch(stand, options), ...more });

/** A database with people in it, and a clock that can be moved. */
function setup(names = ["Ann", "Bo", "Cy"]) {
  const db = openDb(":memory:");
  for (const name of names) db.prepare("INSERT INTO users (name, pass_hash) VALUES (?, 'x')").run(name);
  const clock = { t: START };
  const said = [];
  return { db, clock, said, now: () => clock.t, log: (line) => said.push(line) };
}
const queued = (db) => db.prepare("SELECT account_id, deleted_at FROM deletion_records ORDER BY id").all().map((r) => ({ ...r }));
/** Sets the times of the waiting rows, as if they had been deleted then. */
const deletedAt = (db, iso) => db.prepare("UPDATE deletion_records SET deleted_at = ?").run(iso);

// ---------- the record and its name ----------

test("a record's name is the UTC time, the account number and 8 random hex digits, and nothing else; and reads back", () => {
  const name = deletionRecordName(7, "2026-12-18T10:00:00Z", "3f9a0c1e");
  assert.equal(name, "deleted-2026-12-18T10-00-00Z-id-7-3f9a0c1e");
  assert.deepEqual(readDeletionRecordName(name), { id: 7, at: "2026-12-18T10:00:00Z" });
  // A fresh random part each time, so no two tries share a name.
  const a = deletionRecordName(7, "2026-12-18T10:00:00Z");
  const b = deletionRecordName(7, "2026-12-18T10:00:00Z");
  assert.match(a, RECORD);
  assert.notEqual(a, b);
  for (const [id, at] of [[0, "2026-12-18T10:00:00Z"], [-1, "2026-12-18T10:00:00Z"], [1.5, "2026-12-18T10:00:00Z"], ["7", "2026-12-18T10:00:00Z"], [7, "2026-12-18 10:00:00"], [7, null], [7, "x/../y"]]) {
    assert.equal(deletionRecordName(id, at), null, `${id} at ${at}`);
  }
  for (const bad of ["calories-2026-12-18T10-00-00Z.db", "deleted-2026-12-18T10-00-00Z-id-7", "deleted-2026-12-18T10-00-00Z-id-07-3f9a0c1e", "deleted-2026-12-18T10-00-00Z-id-7-3F9A0C1E", ` ${name}`, `${name}\n`, ""]) {
    assert.equal(readDeletionRecordName(bad), null, JSON.stringify(bad));
  }
});

// ---------- the queue in the database ----------

test("deleting an account queues its number and the UTC time, in the deletion's own transaction, and nothing else", () => {
  const { db } = setup();
  const before = Date.now();
  assert.equal(deleteAccountRows(db, 2), true);
  const [row, ...more] = queued(db);
  assert.deepEqual(more, []);
  assert.equal(row.account_id, 2);
  assert.match(row.deleted_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(Math.abs(Date.parse(row.deleted_at) - before) < 5000, `${row.deleted_at} is the time of the deletion`);
  assert.deepEqual(db.prepare("PRAGMA table_info(deletion_records)").all().map((c) => c.name), ["id", "account_id", "deleted_at"], "the number and the time, nothing else");

  // No account, no record; and a deletion that is rolled back takes its record with it.
  assert.equal(deleteAccountRows(db, 99), false);
  db.exec("BEGIN; DELETE FROM users WHERE id = 3; ROLLBACK");
  assert.deepEqual(queued(db).map((r) => r.account_id), [2]);
  // Any deletion of an account queues one, whatever code makes it (the code before this, after a rollback).
  db.exec("DELETE FROM users WHERE id = 3");
  assert.deepEqual(queued(db).map((r) => r.account_id), [2, 3]);
});

test("the records waiting are stored oldest first, each row deleted once its record is stored", async () => {
  const { db, now, said, log } = setup(["Ann", "Bo", "Cy", "Di"]);
  for (const id of [3, 1, 4]) deleteAccountRows(db, id);
  const written = [];
  const records = makeDeletionRecords({ db, now, log, write: async (name) => written.push(name) });
  assert.deepEqual(await records.drain(), { stored: 3, failed: false });
  assert.deepEqual(written.map((n) => Number(RECORD.exec(n)[1])), [3, 1, 4], "in the order deleted");
  assert.deepEqual(queued(db), []);
  assert.deepEqual(said, written.map((n) => `Deletion recorded beside the backups: ${n}`));
  assert.deepEqual(await records.drain(), { stored: 0, failed: false }, "nothing is left to store");
});

test("a failure to store leaves the records waiting, says so once, warns an admin after an hour, and they are stored once it works", async () => {
  const { db, clock, now, said, log } = setup();
  deleteAccountRows(db, 1);
  deleteAccountRows(db, 2);
  let failWith = new Error("Blob storage refused the record (HTTP 503, ServerBusy).");
  const written = [];
  const records = makeDeletionRecords({
    db, now, log,
    write: async (name) => {
      if (failWith) throw failWith;
      written.push(name);
    },
  });
  // The deletions themselves are done: the accounts are gone, whatever storage says.
  assert.deepEqual(db.prepare("SELECT id FROM users").all().map((u) => u.id), [3]);

  assert.deepEqual(await records.drain(), { stored: 0, failed: true });
  assert.deepEqual(await records.drain(), { stored: 0, failed: true });
  assert.deepEqual(said, ["DELETION RECORD NOT STORED: Blob storage refused the record (HTTP 503, ServerBusy). The records wait in the database and are tried again every minute."], "said once, not at every try");
  assert.deepEqual(queued(db).map((r) => r.account_id), [1, 2]);

  // Not a word to an admin for the first hour, by the time of the oldest deletion waiting.
  deletedAt(db, new Date(START - HOUR + 1000).toISOString().replace(/\.\d{3}Z$/, "Z"));
  assert.equal(records.warning(), null);
  clock.t += 2000;
  assert.equal(
    records.warning(),
    "2 deleted accounts are not yet recorded beside the backups (the oldest deleted at 2026-12-18T11:00:01Z), so a backup put back after the database is lost could bring them back. The latest try failed: Blob storage refused the record (HTTP 503, ServerBusy).",
  );

  // A network failure gives its cause.
  failWith = new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  await records.drain();
  assert.match(records.warning(), /The latest try failed: fetch failed: ECONNREFUSED$/);

  failWith = null;
  assert.deepEqual(await records.drain(), { stored: 2, failed: false });
  assert.deepEqual(queued(db), []);
  assert.equal(records.warning(), null);
  assert.equal(said.at(-1), "Deletion records are stored again.");
  assert.deepEqual(written.map((n) => Number(RECORD.exec(n)[1])), [1, 2]);
});

test("a deletion that has waited 120 days is dropped unstored, with nowhere to store it or somewhere", async () => {
  const dropped = (n) => `Deletion records: ${n} waited ${DELETION_RECORD_DAYS} days without being stored and were dropped; every backup from before them is gone.`;
  // Nowhere (BACKUP_CONTAINER_URL not set): it waits the 120 days to the second, and then goes.
  {
    const { db, clock, now, said, log } = setup();
    deleteAccountRows(db, 1);
    deletedAt(db, "2026-08-20T12:00:00Z"); // 120 days before START
    const records = makeDeletionRecords({ db, now, log });
    await records.drain();
    assert.equal(queued(db).length, 1, "not before the 120 days are up");
    clock.t += 1000;
    await records.drain();
    assert.deepEqual(queued(db), []);
    assert.deepEqual(said, [dropped(1)]);
    // Waiting with nowhere to go is no failure an admin is told of: the backups' warning says there are none.
    assert.equal(records.warning(), null);
  }
  // Somewhere: one too old to be needed is dropped, not stored; one of now is stored.
  {
    const { db, now, said, log } = setup();
    deleteAccountRows(db, 1);
    deletedAt(db, "2026-08-20T11:59:59Z");
    deleteAccountRows(db, 2);
    const written = [];
    const records = makeDeletionRecords({ db, now, log, write: async (name) => written.push(name) });
    assert.deepEqual(await records.drain(), { stored: 1, failed: false });
    assert.deepEqual(written.map((n) => readDeletionRecordName(n).id), [2]);
    assert.equal(said[0], dropped(1));
    assert.deepEqual(queued(db), []);
  }
});

test("a row that is not an account number and a UTC time is dropped, and the others are stored", async () => {
  const { db, now, said, log } = setup();
  db.prepare("INSERT INTO deletion_records (account_id, deleted_at) VALUES (0, '2026-12-18T10:00:00Z'), (5, 'yesterday')").run();
  deleteAccountRows(db, 1);
  const written = [];
  const records = makeDeletionRecords({ db, now, log, write: async (name) => written.push(name) });
  assert.deepEqual(await records.drain(), { stored: 1, failed: false });
  assert.equal(written.length, 1);
  assert.equal(said.filter((s) => / is not an account number and a UTC time, so it was dropped and nothing was stored\.$/.test(s)).length, 2);
  assert.deepEqual(queued(db), []);
});

test("kick runs one drain at a time, and again for a deletion made while it ran", async () => {
  const { db, now, log } = setup();
  const written = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const records = makeDeletionRecords({
    db, now, log,
    write: async (name) => {
      written.push(name);
      if (written.length === 1) await gate;
    },
  });
  deleteAccountRows(db, 1);
  const first = records.kick();
  deleteAccountRows(db, 2);
  assert.equal(records.kick(), first, "the run under way, not a second one");
  release();
  await first;
  assert.deepEqual(written.map((n) => Number(RECORD.exec(n)[1])), [1, 2]);
  assert.deepEqual(queued(db), []);
});

// ---------- the writer ----------

test("a record is stored as an empty blob of its name, signed in as the identity, and never written over", async () => {
  const stand = await blobServer();
  try {
    const write = writerFor(stand);
    const name = deletionRecordName(7, "2026-12-18T10:00:00Z", "3f9a0c1e");
    await write(name);
    const [put] = stand.seen;
    assert.equal(put.method, "PUT");
    assert.equal(put.container, "backups");
    assert.equal(put.name, name);
    assert.deepEqual([put.bytes, put.length, put.chunked], [0, "0", null], "no body, a length of 0, not chunked");
    assert.equal(put.auth, `Bearer ${TOKEN}`);
    assert.equal(put.version, "2023-11-03");
    assert.ok(put.date && !Number.isNaN(Date.parse(put.date)));
    assert.equal(put.type, "BlockBlob");
    assert.equal(put.ifNoneMatch, "*", "stored only if no blob has the name");
    assert.equal(stand.blobs.get(name), 0);

    // Azure's answer when the name is taken comes back as the failure it is, with its code.
    await assert.rejects(write(name), { message: "Blob storage refused the record (HTTP 409, BlobAlreadyExists)." });
    // An error code that is not one of Azure's never reaches the log; the token never does.
    stand.fault = () => ({ status: 403, code: `Bearer ${TOKEN}` });
    await assert.rejects(write(deletionRecordName(8, "2026-12-18T10:00:00Z")), (err) => {
      assert.equal(err.message, "Blob storage refused the record (HTTP 403).");
      return true;
    });
    stand.fault = () => ({ status: 403, code: "AuthorizationPermissionMismatch" });
    await assert.rejects(write(deletionRecordName(8, "2026-12-18T10:00:00Z")), { message: "Blob storage refused the record (HTTP 403, AuthorizationPermissionMismatch)." });
    stand.fault = null;
  } finally {
    stand.close();
  }
});

test("the writer refuses what is not a record's name, a wrong container and a failed sign-in, before any request", async () => {
  const stand = await blobServer();
  try {
    await assert.rejects(writerFor(stand)("calories-2026-12-18T10-00-00Z.db"), /is not the name of a deletion record/);
    for (const containerUrl of ["http://acct.blob.core.windows.net/backups", "https://acct.blob.core.windows.net", ""]) {
      await assert.rejects(writerFor(stand, {}, { containerUrl })(deletionRecordName(1, "2026-12-18T10:00:00Z")), /BACKUP_CONTAINER_URL must look like/);
    }
    await assert.rejects(
      writerFor(stand, { signIn: () => new Response("no", { status: 500 }) })(deletionRecordName(1, "2026-12-18T10:00:00Z")),
      { message: "The host refused a storage sign-in (HTTP 500)." },
    );
    await assert.rejects(
      makeRecordWriter({ containerUrl: CONTAINER, identityEndpoint: "", identityHeader: "", fetch: standFetch(stand) })(deletionRecordName(1, "2026-12-18T10:00:00Z")),
      /no managed identity/,
    );
    assert.deepEqual(stand.seen, [], "no request reached the container");
  } finally {
    stand.close();
  }
});

test("a request that gets no answer is given up at its time limit", async () => {
  const stand = await blobServer();
  try {
    stand.fault = () => new Promise(() => {}); // never answers
    const started = Date.now();
    await assert.rejects(writerFor(stand, {}, { timeoutMs: 200 })(deletionRecordName(1, "2026-12-18T10:00:00Z")), { name: "TimeoutError" });
    assert.ok(Date.now() - started < 5000);
  } finally {
    stand.close();
  }
});

// ---------- through the app ----------

/** A server on 127.0.0.1 with its own database and deletion records stored by `write`. */
async function site(write) {
  const db = openDb(":memory:");
  const said = [];
  const deletionRecords = makeDeletionRecords({ db, write, log: (line) => said.push(line) });
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, deletionRecords,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function person(name) {
    const reg = await fetch(`${base}/api/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
    const id = (await reg.json()).user.id;
    // The app logs the deletion with console.log; kept, not printed.
    const remove = async () => {
      const log = console.log;
      console.log = () => {};
      try {
        const res = await fetch(`${base}/api/me`, {
          method: "DELETE", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ password: "longenough" }),
        });
        return res.status;
      } finally {
        console.log = log;
      }
    };
    return { id, remove };
  }
  return { db, said, deletionRecords, person, close: () => server.close() };
}

test("an account deleted on the site is recorded beside the backups, by number and time alone", async () => {
  const stand = await blobServer();
  const s = await site(writerFor(stand));
  try {
    await s.person("Ann");
    const bo = await s.person("Bo");
    assert.equal(await bo.remove(), 200);
    await s.deletionRecords.kick(); // the run the deletion started, or a new one that finds it done
    const names = [...stand.blobs.keys()];
    assert.equal(names.length, 1);
    const [name] = names;
    assert.match(name, RECORD);
    const { id, at } = readDeletionRecordName(name);
    assert.equal(id, bo.id);
    assert.ok(Math.abs(Date.parse(at) - Date.now()) < 10_000, `${at} is the time of the deletion`);
    assert.equal(stand.blobs.get(name), 0, "the blob is empty: its name is the whole record");
    assert.deepEqual(queued(s.db), [], "stored, so no longer in the database");
    assert.deepEqual(s.said, [`Deletion recorded beside the backups: ${name}`]);
  } finally {
    s.close();
    stand.close();
  }
});

test("storage that hangs or fails never holds up or undoes a deletion; the record waits and is stored later", async () => {
  let behave = () => new Promise(() => {}); // a request that never comes back
  const written = [];
  const s = await site(async (name) => {
    await behave();
    written.push(name);
  });
  try {
    const bo = await s.person("Bo");
    const started = Date.now();
    assert.equal(await bo.remove(), 200);
    assert.ok(Date.now() - started < 5000, "answered without waiting for storage");
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(bo.id).n, 0, "the account is gone");
    assert.deepEqual(queued(s.db).map((r) => r.account_id), [bo.id], "its record waits");

    // A refusal, in a fresh set of records over the same database (the hung run never ends).
    behave = async () => {
      throw new Error("Blob storage refused the record (HTTP 403, AuthorizationPermissionMismatch).");
    };
    const said = [];
    const again = makeDeletionRecords({ db: s.db, log: (line) => said.push(line), write: async (name) => {
      await behave();
      written.push(name);
    } });
    assert.deepEqual(await again.drain(), { stored: 0, failed: true });
    assert.deepEqual(queued(s.db).map((r) => r.account_id), [bo.id]);
    behave = async () => {};
    assert.deepEqual(await again.drain(), { stored: 1, failed: false });
    assert.deepEqual(written.map((n) => readDeletionRecordName(n).id), [bo.id]);
    assert.deepEqual(queued(s.db), []);
  } finally {
    s.close();
  }
});
