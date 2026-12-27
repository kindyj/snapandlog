import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { PHOTO_TOTALS, openDb, photoTag } from "../server/db.js";
import { makePhotoClearer } from "../server/photo-clear.js";
import { makePhotoMover } from "../server/photo-move.js";
import { CHECK_NAME, PHOTO_NAME, RENEW_MOST_MS, checkPhotoStore, makePhotoCleaner, makePhotoStore, newPhotoName, parseList } from "../server/photos.js";
import { listenOn } from "./serve.js";

// Meal photos kept in Azure Blob Storage (issue #138): the store (server/photos.js), its clean-up,
// and every path a photo takes through the app, each with the photo in the database (no store, as
// before) and in Blob Storage. Blob Storage is a stand-in on 127.0.0.1 that answers as the Blob
// REST API does for the calls the store makes; the managed identity is a stub. Neither the real
// service's headers and errors nor its soft delete are tested here (they cannot be without Azure).

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
const CONTAINER = "https://acct.blob.core.windows.net/photos";
const IDENTITY = "http://169.254.130.5:8081/msi/token"; // never asked: the stub answers for it
const TOKEN = "tok-3f9a-not-a-real-token";
const START = Date.parse("2026-12-07T12:00:00Z");
const HOUR = 60 * 60_000;

/** A JPEG's worth of bytes, different for each seed. */
const jpeg = (seed, size = 1000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, seed)]);
const dataUrl = (bytes) => `data:image/jpeg;base64,${bytes.toString("base64")}`;
const meal = (over = {}) => ({
  day: "2026-12-07",
  title: "Lunch",
  source: "photo",
  items: [{ name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
  ...over,
});
const until = async (what, check, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) if (await check()) return;
  assert.fail(`timed out waiting for ${what}`);
};
const quiet = async (fn) => {
  const said = [];
  const [log, error] = [console.log, console.error];
  console.log = (...a) => said.push(a.join(" "));
  console.error = (...a) => said.push(a.join(" "));
  try {
    await fn(said);
  } finally {
    [console.log, console.error] = [log, error];
  }
  return said;
};

// ---------- the stand-in for Blob Storage ----------

const RFC1123 = (ms) => new Date(ms).toUTCString();
const xmlEscape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A container named "photos", in memory, behind the calls photos.js makes. `blobs` maps a name to
 * { bytes, at } (at: when it was written, by `clock`). `seen` lists every request, with the
 * headers that shape it. `fault(req, name)` may answer for a request: a status, or { status,
 * code, header, body }, or a promise that never settles (no answer). An error is answered as
 * Azure documents it: the code in x-ms-error-code (left out with `header: false`) and in the
 * body's <Code> (`body` replaces the body). `afterPut(name)` runs once a blob is stored and
 * before its 201 goes back.
 */
async function blobServer({ clock = () => Date.now() } = {}) {
  const blobs = new Map();
  const seen = [];
  const stand = { blobs, seen, fault: null, afterPut: null };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://stand-in");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const [container, raw] = url.pathname.split("/").filter(Boolean);
    const name = raw === undefined ? null : decodeURIComponent(raw);
    const shape = ["x-ms-version", "x-ms-blob-type", "if-none-match"].map((h) => [h, req.headers[h]]);
    seen.push({ method: req.method, name, list: url.searchParams.get("comp") === "list", prefix: url.searchParams.get("prefix"), shape });
    const fail = (status, code, { header = true, body } = {}) => {
      res.writeHead(status, code && header ? { "x-ms-error-code": code } : {});
      res.end(body ?? (code ? `<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code><Message>Stand-in.\nRequestId:0</Message></Error>` : ""));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return fail(403, "AuthenticationFailed");
    if (!req.headers["x-ms-version"] || !req.headers["x-ms-date"]) return fail(400, "MissingRequiredHeader");
    const faulted = await stand.fault?.(req, name);
    if (faulted) return fail(faulted.status ?? faulted, faulted.code, faulted);
    if (container !== "photos") return fail(404, "ContainerNotFound");
    if (name === null && req.method === "GET" && url.searchParams.get("comp") === "list") {
      const max = Number(url.searchParams.get("maxresults")) || 5000;
      const marker = url.searchParams.get("marker") ?? "";
      const prefix = url.searchParams.get("prefix") ?? "";
      const names = [...blobs.keys()].sort().filter((n) => n >= marker && n.startsWith(prefix));
      const page = names.slice(0, max);
      const next = names[max] ?? "";
      const items = page.map((n) => {
        const at = RFC1123(blobs.get(n).at);
        return `<Blob><Name>${xmlEscape(n)}</Name><Properties><Creation-Time>${at}</Creation-Time><Last-Modified>${at}</Last-Modified><Content-Length>${blobs.get(n).bytes.length}</Content-Length></Properties></Blob>`;
      });
      res.writeHead(200, { "Content-Type": "application/xml" });
      return res.end(`<?xml version="1.0" encoding="utf-8"?><EnumerationResults ContainerName="photos"><MaxResults>${max}</MaxResults><Blobs>${items.join("")}</Blobs><NextMarker>${xmlEscape(next)}</NextMarker></EnumerationResults>`);
    }
    if (req.method === "PUT") {
      if (req.headers["if-none-match"] === "*" && blobs.has(name)) return fail(409, "BlobAlreadyExists");
      if (req.headers["x-ms-blob-type"] !== "BlockBlob") return fail(400, "InvalidHeaderValue");
      blobs.set(name, { bytes: Buffer.concat(chunks), at: clock() });
      await stand.afterPut?.(name);
      res.writeHead(201);
      return res.end();
    }
    if (req.method === "GET") {
      const blob = blobs.get(name);
      if (!blob) return fail(404, "BlobNotFound");
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": blob.bytes.length });
      return res.end(blob.bytes);
    }
    if (req.method === "DELETE") {
      if (!blobs.delete(name)) return fail(404, "BlobNotFound");
      res.writeHead(202);
      return res.end();
    }
    fail(405);
  });
  await listenOn(server);
  stand.base = `http://127.0.0.1:${server.address().port}`;
  stand.close = () => {
    server.closeAllConnections();
    server.close();
  };
  /** How many requests of this method (and kind) it has had. */
  stand.count = (method, list = false) => seen.filter((s) => s.method === method && s.list === list).length;
  return stand;
}

/**
 * The fetch the store is given: the identity endpoint answers with TOKEN (counted in signIns.n),
 * and the container's https address is sent to the stand-in instead.
 */
function storeFetch(stand, { signIns = { n: 0 }, expiresOn = () => Math.floor(Date.now() / 1000) + 3600, identity = null } = {}) {
  return async (url, init) => {
    if (String(url).startsWith(IDENTITY)) {
      signIns.n += 1;
      assert.equal(init.headers["X-IDENTITY-HEADER"], "hdr");
      if (identity) return identity();
      const expires = expiresOn();
      return Response.json(expires === null ? { access_token: TOKEN } : { access_token: TOKEN, expires_on: String(expires) });
    }
    return fetch(String(url).replace("https://acct.blob.core.windows.net", stand.base), init);
  };
}
const storeFor = (stand, options = {}, more = {}) =>
  makePhotoStore({ containerUrl: CONTAINER, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: storeFetch(stand, options), ...more });

// ---------- the app, with or without a store ----------

/**
 * A server on 127.0.0.1 with its own database, and with a photo store when `store` is true. `clock`
 * is the app's clock and the stand-in's. `person(name)` signs someone up. `storeWith` goes to the
 * store's fetch (storeFetch) and `storeMore` to makePhotoStore.
 */
async function site({ store = true, limits = {}, db = openDb(":memory:"), cleaner = {}, timeouts = {}, stand = null, storeWith = {}, storeMore = {} } = {}) {
  let clock = START;
  const blob = store ? (stand ?? (await blobServer({ clock: () => clock }))) : null;
  const photoStore = store ? storeFor(blob, storeWith, { timeouts, ...storeMore }) : null;
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, now: () => clock, limits,
    photoStore, photoCleaner: { pauseMs: 0, ...cleaner },
  });
  const server = await listenOn(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  async function person(name) {
    const reg = await fetch(`${base}/api/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    assert.equal(reg.status, 201, `sign-up of ${name}`);
    const cookie = reg.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
    const id = (await reg.json()).user.id;
    /** A request as this person: { status, headers, body } (body: JSON, or the bytes). */
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(base + url, {
        method,
        headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const isJson = res.headers.get("content-type")?.includes("json");
      return { status: res.status, headers: res.headers, body: isJson ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    /** Saves a meal with this photo (bytes), or as given; resolves the reply. */
    const save = (bytes, over = {}) => call("POST", "/api/meals", meal({ thumb: bytes ? dataUrl(bytes) : undefined, ...over }));
    const thumb = (id, v, headers) => call("GET", `/api/meals/${id}/thumb${v === undefined ? "" : `?v=${v}`}`, null, headers);
    return { id, call, save, thumb };
  }
  const cleaned = () => app.locals.photoCleaner?.kick();
  return {
    db, app, blob, base, person, cleaned, photoStore,
    setClock: (ms) => (clock = ms),
    close: () => {
      server.close();
      if (!stand) blob?.close();
    },
  };
}

/** Where a meal's photo is: { thumb: bytes or null, name, bytes, v }. */
const whereIs = (db, mealId) => {
  const row = db.prepare(
    `SELECT m.thumb, b.name, b.bytes, t.v FROM meals m
       LEFT JOIN photo_blobs b ON b.meal_id = m.id LEFT JOIN photo_tags t ON t.meal_id = m.id WHERE m.id = ?`,
  ).get(mealId);
  return row && { thumb: row.thumb ? Buffer.from(row.thumb) : null, name: row.name, bytes: row.bytes, v: row.v };
};

/** The files in a ZIP the export wrote (stored, not compressed): [{ name, data }]. */
function zipEntries(buf) {
  const out = [];
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50;) {
    const size = buf.readUInt32LE(at + 18);
    const nameLength = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLength).toString("latin1");
    const start = at + 30 + nameLength + extra;
    out.push({ name, data: buf.subarray(start, start + size) });
    at = start + size;
  }
  return out;
}

const KINDS = [["the database", false], ["Blob Storage", true]];

// ---------- the store ----------

test("a photo goes up under a random name, comes back, is listed and is deleted, and is never written over", async () => {
  const stand = await blobServer();
  try {
    const store = storeFor(stand);
    const names = new Set(Array.from({ length: 200 }, newPhotoName));
    assert.equal(names.size, 200);
    for (const n of names) assert.match(n, PHOTO_NAME);
    const name = newPhotoName();
    const bytes = jpeg(1);
    await store.put(name, bytes);
    assert.deepEqual(await store.get(name), bytes);
    await assert.rejects(store.put(name, jpeg(2)), (err) => err.status === 409 && /BlobAlreadyExists/.test(err.message));
    assert.deepEqual(await store.get(name), bytes, "the first photo is kept");
    const listed = await store.list();
    assert.deepEqual(listed.blobs.map((b) => b.name), [name]);
    assert.equal(listed.next, null);
    assert.equal(await store.remove(name), true);
    assert.equal(await store.remove(name), false, "not there any more");
    assert.equal(await store.get(name), null);
    // Only names of the form the app gives are ever sent anywhere.
    const before = stand.seen.length;
    for (const bad of ["../backups/calories.db", "a.jpg", `${"A".repeat(32)}.png`, `${"A".repeat(31)}/.jpg`]) {
      await assert.rejects(store.get(bad), /not the name of a meal photo/);
      await assert.rejects(store.remove(bad), /not the name of a meal photo/);
      await assert.rejects(store.put(bad, bytes), /not the name of a meal photo/);
    }
    assert.equal(stand.seen.length, before, "nothing was sent");
  } finally {
    stand.close();
  }
});

test("the store signs in once for calls made together, keeps the token, and asks again five minutes before it runs out", async () => {
  const stand = await blobServer();
  try {
    let now = START;
    const signIns = { n: 0 };
    const store = storeFor(stand, { signIns, expiresOn: () => Math.floor(now / 1000) + 3600 }, { now: () => now });
    const name = newPhotoName();
    await store.put(name, jpeg(1));
    await Promise.all(Array.from({ length: 5 }, () => store.get(name)));
    assert.equal(signIns.n, 1);
    now += 54 * 60_000;
    await store.get(name);
    assert.equal(signIns.n, 1, "54 minutes into an hour's token");
    now += 2 * 60_000;
    await store.get(name);
    assert.equal(signIns.n, 2, "56 minutes in, it is asked for again");
    // A host that does not say when it runs out: kept ten minutes.
    const unsaid = { n: 0 };
    const other = storeFor(stand, { signIns: unsaid, expiresOn: () => null }, { now: () => now });
    await other.get(name);
    now += 9 * 60_000;
    await other.get(name);
    assert.equal(unsaid.n, 1);
    now += 2 * 60_000;
    await other.get(name);
    assert.equal(unsaid.n, 2);
  } finally {
    stand.close();
  }
});

test("a store that refuses, fails or does not answer is an error that names what failed and never carries the token", async () => {
  const stand = await blobServer();
  try {
    const store = storeFor(stand, {}, { timeouts: { get: 200, put: 200 } });
    const name = newPhotoName();
    const errors = [];
    const caught = (p) => p.then(() => assert.fail("it should fail"), (err) => (errors.push(err), err));

    stand.fault = () => 500;
    assert.match((await caught(store.put(name, jpeg(1)))).message, /refused the photo's upload \(HTTP 500\)/);
    stand.fault = () => ({ status: 403, code: "AuthorizationPermissionMismatch" });
    assert.match((await caught(store.get(name))).message, /refused the photo's read \(HTTP 403, AuthorizationPermissionMismatch\)/);
    // A wrong container is an error, never "no photo".
    stand.fault = () => ({ status: 404, code: "ContainerNotFound" });
    assert.match((await caught(store.get(name))).message, /ContainerNotFound/);
    await caught(store.remove(name));
    // No answer at all: given up at the time limit.
    stand.fault = () => new Promise(() => {});
    const started = Date.now();
    assert.match((await caught(store.get(name))).message, /did not answer the photo's read: no answer in 0.2 s/);
    assert.ok(Date.now() - started < 2000);
    stand.fault = null;

    // A sign-in that is refused, or a host with no identity.
    const refused = storeFor(stand, { identity: () => new Response("no", { status: 400 }) });
    assert.match((await caught(refused.get(name))).message, /sign-in to Blob Storage failed: The host refused a storage sign-in \(HTTP 400\)/);
    const none = makePhotoStore({ containerUrl: CONTAINER, fetch: storeFetch(stand) });
    assert.match((await caught(none.get(name))).message, /no managed identity/);
    // An address that is not a container: every call fails, and nothing is sent.
    const before = stand.seen.length;
    for (const bad of ["http://acct.blob.core.windows.net/photos", "https://acct.blob.core.windows.net", "https://acct.blob.core.windows.net/photos?sv=sas", ""]) {
      const wrong = makePhotoStore({ containerUrl: bad, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: storeFetch(stand) });
      assert.match((await caught(wrong.get(name))).message, /PHOTOS_CONTAINER_URL must look like/);
    }
    assert.equal(stand.seen.length, before);

    for (const err of errors) {
      assert.doesNotMatch(`${err.message} ${err.stack} ${err.cause?.message ?? ""}`, new RegExp(TOKEN), "the token is never in an error");
    }
  } finally {
    stand.close();
  }
});

test("a listing is read for its names, times and next page, and a blob whose age is not known is taken as new", () => {
  const xml =
    '<?xml version="1.0" encoding="utf-8"?><EnumerationResults><Blobs>' +
    "<Blob><Name>a&amp;b.jpg</Name><Properties><Creation-Time>Mon, 07 Dec 2026 10:00:00 GMT</Creation-Time><Last-Modified>Mon, 07 Dec 2026 11:00:00 GMT</Last-Modified></Properties></Blob>" +
    "<Blob><Name>no-times.jpg</Name><Properties></Properties></Blob>" +
    "</Blobs><NextMarker>2!72!abc&lt;</NextMarker></EnumerationResults>";
  assert.deepEqual(parseList(xml), {
    blobs: [{ name: "a&b.jpg", at: Date.parse("2026-12-07T11:00:00Z") }, { name: "no-times.jpg", at: Infinity }],
    next: "2!72!abc<",
  });
  assert.deepEqual(parseList("<EnumerationResults><Blobs /><NextMarker /></EnumerationResults>"), { blobs: [], next: null });
});

test("a 404 is 'no such blob' only with the code BlobNotFound, read from the header or, without one, from the body", async () => {
  const stand = await blobServer();
  try {
    const store = storeFor(stand);
    const name = newPhotoName();
    // Azure sends the code in both; either alone is enough.
    assert.equal(await store.get(name), null);
    assert.equal(await store.remove(name), false);
    stand.fault = () => ({ status: 404, code: "BlobNotFound", header: false });
    assert.equal(await store.get(name), null, "the code from the body");
    assert.equal(await store.remove(name), false);
    // Spaces around the code, in the header or in the body, are not part of it.
    stand.fault = () => ({ status: 404, code: "  BlobNotFound  " });
    assert.equal(await store.get(name), null, "the header's code, trimmed");
    stand.fault = () => ({ status: 404, header: false, body: "<Error><Code>\n  BlobNotFound\n</Code></Error>" });
    assert.equal(await store.remove(name), false, "the body's code, trimmed");
    // A missing container with no header is still a missing container: an error, never "no photo".
    stand.fault = () => ({ status: 404, code: "ContainerNotFound", header: false });
    await assert.rejects(store.get(name), (err) => err.status === 404 && err.code === "ContainerNotFound");
    await assert.rejects(store.remove(name), /refused the photo's deletion \(HTTP 404, ContainerNotFound\)/);
    // A 404 whose code cannot be read at all is an error too.
    for (const body of ["", "<html>Not Found</html>"]) {
      stand.fault = () => ({ status: 404, body });
      await assert.rejects(store.get(name), (err) => err.status === 404 && err.code === null && /refused the photo's read \(HTTP 404\)\./.test(err.message));
      await assert.rejects(store.remove(name), /refused the photo's deletion \(HTTP 404\)\./);
    }
  } finally {
    stand.close();
  }
});

test("at start, the check makes a real round trip on a blob of its own, through the photos' own requests, and logs each step", async () => {
  const stand = await blobServer();
  try {
    const lines = [];
    const said = { log: (l) => lines.push(`LOG ${l}`), warn: (l) => lines.push(`WARN ${l}`) };
    const store = storeFor(stand);
    // A photo already there is never touched by the check.
    const kept = newPhotoName();
    await store.put(kept, jpeg(1));
    const before = stand.seen.length;
    assert.equal(await checkPhotoStore(store, { ...said, bytes: Buffer.from("a check\n") }), true);
    const sent = stand.seen.slice(before);
    const probe = sent[0].name;
    assert.match(probe, CHECK_NAME);
    assert.doesNotMatch(probe, PHOTO_NAME);
    assert.deepEqual(
      sent.map((s) => [s.method, s.list ? `list ${s.prefix}` : s.name]),
      [["PUT", probe], ["GET", probe], ["GET", `list ${probe}`], ["DELETE", probe], ["GET", probe], ["DELETE", probe]],
    );
    // The same requests as a photo's: the upload carries the same headers.
    assert.deepEqual(sent[0].shape, stand.seen.find((s) => s.method === "PUT" && s.name === kept).shape);
    assert.deepEqual([...stand.blobs.keys()], [kept], "its blob is gone, and the photo is kept");
    assert.deepEqual(lines.slice(0, 6).map((l) => l.replace(probe, "NAME")), [
      "LOG Photo store check, step 1 of 6 (upload NAME): answered HTTP 201, 8 bytes.",
      "LOG Photo store check, step 2 of 6 (read it back): answered HTTP 200, the same 8 bytes.",
      "LOG Photo store check, step 3 of 6 (list with its name as the prefix): answered HTTP 200, found.",
      "LOG Photo store check, step 4 of 6 (delete it): answered HTTP 202.",
      "LOG Photo store check, step 5 of 6 (read it again): answered HTTP 404, BlobNotFound, gone, as it should be.",
      "LOG Photo store check, step 6 of 6 (delete it a second time): answered HTTP 404, BlobNotFound, which the deletes take as already gone.",
    ]);
    assert.match(lines[6], /^LOG Photo store check: all 6 steps passed in \d+ ms, on https:\/\/acct\.blob\.core\.windows\.net\/photos\. New meal photos are kept there\.$/);
    assert.equal(lines.length, 7);
    // The deletes and the sweep never touch a check's blob, even one left behind and old.
    const db = openDb(":memory:");
    const left = "probe-AAAAAAAAAAAAAAAAAAAAAA.txt";
    assert.match(left, CHECK_NAME);
    stand.blobs.set(left, { bytes: Buffer.from("x"), at: START - 48 * HOUR });
    db.prepare("INSERT INTO photo_deletes (name) VALUES (?)").run(left);
    const cleaner = makePhotoCleaner({ db, store, now: () => START, log: () => {}, warn: () => {} });
    await cleaner.kick();
    await cleaner.sweep();
    assert.ok(stand.blobs.has(left));
    assert.equal(stand.seen.filter((s) => s.method === "DELETE" && s.name === left).length, 0);
    // And the check's own calls take only a name of its form.
    await assert.rejects(store.checkCalls.remove(kept), /not the name of the start check's blob/);
    assert.ok(stand.blobs.has(kept));
  } finally {
    stand.close();
  }
});

test("a check that fails says at which step, with Azure's code and the start of its answer, never a token or signature, and deletes its blob", async () => {
  const stand = await blobServer();
  try {
    const run = async (store = storeFor(stand)) => {
      const lines = [];
      const passed = await checkPhotoStore(store, { log: (l) => lines.push(`LOG ${l}`), warn: (l) => lines.push(`WARN ${l}`) });
      return { passed, lines, last: lines.at(-1) };
    };
    const where = "on https://acct.blob.core.windows.net/photos";

    // Refused at the read: the answer's body echoes credentials, which the log never shows.
    const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJzdG9yYWdlIn0.c2lnbmF0dXJl";
    stand.fault = (req) => (req.method === "GET" && !req.url.includes("comp=list")
      ? { status: 403, code: "AuthorizationPermissionMismatch", body: `<?xml version="1.0"?><Error><Code>AuthorizationPermissionMismatch</Code><Message>No.\n Bearer ${TOKEN} ${jwt} https://x/?sv=1&sig=SECRETSIG</Message></Error>` }
      : null);
    let r = await run();
    assert.equal(r.passed, false);
    const step = r.lines.find((l) => l.includes("step 2 of 6"));
    assert.match(step, /^WARN Photo store check, step 2 of 6 \(read it back\): FAILED, Blob Storage refused the check's read \(HTTP 403, AuthorizationPermissionMismatch\)\. Azure's answer began: <\?xml/);
    assert.match(step, /Bearer \[token\] \[token\] https:\/\/x\/\?sv=1&sig=\[signature\]/);
    assert.match(r.lines.at(-2), /^LOG Photo store check: its blob probe-\S+ was deleted after the failure\.$/);
    assert.match(r.last, new RegExp(`^WARN PHOTO STORE CHECK FAILED at step 2 of 6 \\(read it back\\) ${where}: Blob Storage refused the check's read \\(HTTP 403, AuthorizationPermissionMismatch\\)\\. `));
    assert.equal(stand.blobs.size, 0, "its blob was deleted");
    for (const l of r.lines) {
      for (const secret of [TOKEN, jwt, "SECRETSIG"]) assert.ok(!l.includes(secret), `${secret} in: ${l}`);
    }

    // An error code that is not of Azure's form, here the token, in the header or in the body: never logged.
    for (const header of [true, false]) {
      stand.fault = (req) => (req.method === "GET" && !req.url.includes("comp=list") ? { status: 403, code: `Bearer ${TOKEN}`, header, body: `<Error><Code>${TOKEN}</Code></Error>` } : null);
      r = await run();
      assert.match(r.lines.find((l) => l.includes("step 2 of 6")), /FAILED, Blob Storage refused the check's read \(HTTP 403, \(unreadable code\)\)\./);
      for (const l of r.lines) assert.ok(!l.includes(TOKEN), `the token in: ${l}`);
    }
    assert.equal(stand.blobs.size, 0);

    // Stored wrong: the bytes that come back are not the bytes sent.
    stand.fault = null;
    stand.afterPut = (name) => stand.blobs.get(name).bytes.fill(0x21);
    r = await run();
    assert.match(r.lines.find((l) => l.includes("step 2 of 6")), /^WARN Photo store check, step 2 of 6 \(read it back\): FAILED, HTTP 200, but \d+ bytes came back, not the \d+ sent\.$/);
    assert.match(r.last, /^WARN PHOTO STORE CHECK FAILED at step 2 of 6/);
    assert.equal(stand.blobs.size, 0);
    stand.afterPut = null;

    // Refused at the upload: the deletion after it finds nothing, and says it was never stored.
    stand.fault = (req) => (req.method === "PUT" ? 500 : null);
    r = await run();
    assert.equal(r.lines.length, 3);
    assert.match(r.lines[0], /^WARN Photo store check, step 1 of 6 \(upload probe-\S+\): FAILED, Blob Storage refused the check's upload \(HTTP 500\)\.$/);
    assert.match(r.lines[1], /^LOG Photo store check: its blob probe-\S+ was never stored\.$/);
    assert.match(r.last, /^WARN PHOTO STORE CHECK FAILED at step 1 of 6/);

    // The sign-in fails, so the upload is never sent, and the clean-up fails the same way: the
    // log does not say a blob was left behind.
    const noSignIn = storeFor(stand, { identity: () => new Response("down", { status: 500 }) });
    const requests = stand.seen.length;
    r = await run(noSignIn);
    assert.equal(stand.seen.length, requests, "nothing reached the store");
    assert.equal(r.lines.length, 3);
    assert.match(r.lines[0], /^WARN Photo store check, step 1 of 6 \(upload probe-\S+\): FAILED, The sign-in to Blob Storage failed/);
    assert.match(r.lines[1], /^WARN Photo store check: whether the failed upload stored probe-\S+ is not known, and the clean-up could not find out \(The sign-in to Blob Storage failed: .*\)\. Most likely it was never stored; if it was, it is \d+ bytes/);
    assert.ok(!r.lines[1].includes("delete it by hand"));

    // An upload whose answer never comes after the blob was stored: the log names the blob, and it is deleted.
    stand.fault = null;
    stand.afterPut = () => new Promise((resolve) => setTimeout(resolve, 600));
    r = await run(storeFor(stand, {}, { timeouts: { put: 200 } }));
    const timedOut = /^WARN Photo store check, step 1 of 6 \(upload (probe-\S+)\): FAILED, Blob Storage did not answer the check's upload: no answer in 0\.2 s\.$/;
    assert.match(r.lines[0], timedOut);
    const named = r.lines[0].match(timedOut)[1];
    assert.equal(r.lines[1], `LOG Photo store check: its blob ${named} was deleted after the failure.`);
    assert.equal(stand.blobs.size, 0);
    stand.afterPut = null;

    // Not found in the listing, and a deletion that fails too: the blob is left, and the log names it.
    stand.fault = (req) => (req.url.includes("comp=list") ? 503 : req.method === "DELETE" ? { status: 409, code: "LeaseIdMissing" } : null);
    r = await run();
    assert.match(r.lines.find((l) => l.includes("step 3 of 6")), /FAILED, Blob Storage refused the check's listing \(HTTP 503\)/);
    assert.match(r.lines.at(-2), /^WARN Photo store check: its blob (probe-\S+) could not be deleted after the failure \(Blob Storage refused the check's deletion \(HTTP 409, LeaseIdMissing\)\)\. It is \d+ bytes/);
    assert.match(r.last, /^WARN PHOTO STORE CHECK FAILED at step 3 of 6 \(list with its name as the prefix\)/);
    assert.equal(stand.blobs.size, 1);
    stand.fault = null;
    stand.blobs.clear();

    // A setting with a query string: every call fails, and the log shows the address without it.
    const signed = makePhotoStore({ containerUrl: `${CONTAINER}?sv=2023&sig=SECRETSIG`, identityEndpoint: IDENTITY, identityHeader: "hdr", fetch: storeFetch(stand) });
    assert.equal(signed.where, CONTAINER);
    r = await run(signed);
    assert.match(r.last, new RegExp(`^WARN PHOTO STORE CHECK FAILED at step 1 of 6 \\(upload probe-\\S+\\) ${where}: PHOTOS_CONTAINER_URL must look like`));
    for (const l of r.lines) assert.ok(!l.includes("sig=") && !l.includes("SECRETSIG"), l);
  } finally {
    stand.close();
  }
});

test("the check's second deletion passes only with the answer the deletes take as already gone", async () => {
  const stand = await blobServer();
  try {
    const run = async () => {
      const lines = [];
      const passed = await checkPhotoStore(storeFor(stand), { log: (l) => lines.push(`LOG ${l}`), warn: (l) => lines.push(`WARN ${l}`) });
      return { passed, lines, last: lines.at(-1) };
    };
    const secondDelete = (answer) => {
      let deletes = 0;
      stand.fault = (req) => (req.method === "DELETE" && ++deletes === 2 ? answer : null);
    };
    // What a soft-deleted blob might answer, other than 404 BlobNotFound: each would stop the deletes.
    for (const [answer, said] of [
      [{ status: 404, code: "ResourceNotFound" }, "HTTP 404, ResourceNotFound"],
      [{ status: 404 }, "HTTP 404"],
      [{ status: 409, code: "BlobNotFound" }, "HTTP 409, BlobNotFound"],
    ]) {
      secondDelete(answer);
      const r = await run();
      assert.equal(r.passed, false, said);
      assert.equal(r.lines.find((l) => l.includes("step 6 of 6")), `WARN Photo store check, step 6 of 6 (delete it a second time): FAILED, Blob Storage refused the check's deletion (${said}).${answer.code ? ` Azure's answer began: <?xml version="1.0" encoding="utf-8"?><Error><Code>${answer.code}</Code><Message>Stand-in. RequestId:0</Message></Error>` : ""}`);
      assert.match(r.last, new RegExp(`^WARN PHOTO STORE CHECK FAILED at step 6 of 6 \\(delete it a second time\\) on https://acct\\.blob\\.core\\.windows\\.net/photos: Blob Storage refused the check's deletion \\(${said.replace(/[()]/g, "\\$&")}\\)\\. The deletes would take that answer as the store failing`));
      assert.equal(stand.blobs.size, 0);
    }
    // A second deletion that answers as if it deleted something.
    secondDelete({ status: 202 });
    const r = await run();
    assert.equal(r.passed, false);
    assert.ok(r.lines.includes("WARN Photo store check, step 6 of 6 (delete it a second time): FAILED, HTTP 202, but it answered as if it deleted the blob again."));
    assert.match(r.last, /^WARN PHOTO STORE CHECK FAILED at step 6 of 6/);
  } finally {
    stand.close();
  }
});

// ---------- the clean-up ----------

/** A database with one person, and meals whose photos are the given names (null: no photo). Uploads each name. */
async function withBlobs(stand, names) {
  const db = openDb(":memory:");
  db.exec("INSERT INTO users (name, pass_hash) VALUES ('Ann', 'x')");
  const store = storeFor(stand);
  const meals = [];
  for (const name of names) {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (1, '2026-12-07', 'm', 'photo')").run();
    if (name) {
      await store.put(name, jpeg(meals.length + 1));
      db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, 1, ?, 1000)").run(id, name);
    }
    meals.push(Number(id));
  }
  return { db, store, meals };
}

test("a photo let go of is queued in the same transaction, deleted after it, a bounded run at a time, and the rest wait through a failure", async () => {
  const stand = await blobServer();
  try {
    const names = Array.from({ length: 5 }, newPhotoName);
    const { db, store } = await withBlobs(stand, names);
    const lines = [];
    const cleaner = makePhotoCleaner({ db, store, deletesPerRun: 2, deleting: 2, pauseMs: 0, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) });
    // A transaction that fails queues nothing: the queue is written by the database itself.
    assert.throws(() => db.exec("BEGIN; DELETE FROM users WHERE id = 1; SELECT no_such_function(); COMMIT;"));
    db.exec("ROLLBACK");
    assert.equal(cleaner.waiting(), 0);
    db.exec("DELETE FROM users WHERE id = 1"); // the account, and by the cascades its meals and photo rows
    assert.equal(cleaner.waiting(), 5);
    assert.equal(stand.blobs.size, 5, "nothing deleted before the clean-up runs");

    assert.deepEqual(await cleaner.drain(), { deleted: 2, skipped: 0, left: 3, failed: false });
    assert.equal(stand.blobs.size, 3);
    assert.equal(lines.at(-1), "Photo deletes: 2 deleted, 0 refused and skipped, 0 dropped from the queue (pointed to again, or not a photo's name), 3 left.");
    // A store that is down stops the run at once: one request, not one per name.
    stand.fault = (req) => (req.method === "DELETE" ? 503 : null);
    const sent = stand.count("DELETE");
    assert.deepEqual(await cleaner.drain(), { deleted: 0, skipped: 0, left: 3, failed: true });
    assert.equal(stand.count("DELETE") - sent, 2, "the one batch of two, then it stopped");
    assert.deepEqual(await cleaner.drain(), { deleted: 0, skipped: 0, left: 3, failed: true });
    assert.equal(lines.filter((l) => l.startsWith("WARN PHOTO DELETE FAILED")).length, 1, "said once while it keeps failing");
    assert.ok(!lines.some((l) => l.startsWith("Photo deletes: 0")), "a run that did nothing logs no counts");
    stand.fault = null;
    await cleaner.kick();
    assert.equal(cleaner.waiting(), 0);
    assert.equal(stand.blobs.size, 0);
    assert.ok(lines.includes("Photo deletes work again."));
    for (const l of lines) assert.ok(!l.includes(TOKEN));
  } finally {
    stand.close();
  }
});

test("a queued photo that a meal points to again is dropped from the queue and kept, and a photo shared by two meals goes with the last", async () => {
  const stand = await blobServer();
  try {
    const shared = newPhotoName();
    const { db, store, meals } = await withBlobs(stand, [shared, null]);
    const cleaner = makePhotoCleaner({ db, store, pauseMs: 0, log: () => {}, warn: () => {} });
    // The second meal is the first logged again: the same photo, shared.
    db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, 1, ?, 1000)").run(meals[1], shared);
    db.prepare("DELETE FROM meals WHERE id = ?").run(meals[0]);
    assert.equal(cleaner.waiting(), 0, "still used by the copy");
    // Queued by hand while a meal points to it: the drain checks again, and keeps it.
    db.prepare("INSERT INTO photo_deletes (name) VALUES (?)").run(shared);
    await cleaner.kick();
    assert.equal(cleaner.waiting(), 0);
    assert.ok(stand.blobs.has(shared));
    db.prepare("DELETE FROM meals WHERE id = ?").run(meals[1]);
    assert.equal(cleaner.waiting(), 1);
    await cleaner.kick();
    assert.equal(stand.blobs.size, 0);
  } finally {
    stand.close();
  }
});

test("a blob that cannot be deleted for a reason of its own is skipped and put at the back, said once, and the rest of the queue goes on", async () => {
  const stand = await blobServer();
  try {
    const { db, store } = await withBlobs(stand, Array.from({ length: 6 }, newPhotoName));
    const lines = [];
    const cleaner = makePhotoCleaner({ db, store, deleting: 2, pauseMs: 0, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) });
    db.exec("DELETE FROM users WHERE id = 1");
    db.exec("UPDATE photo_deletes SET queued_at = '2026-01-01 00:00:00'");
    const queued = () => db.prepare("SELECT name, queued_at FROM photo_deletes ORDER BY queued_at, name").all();
    const stuck = queued()[0].name; // first in the queue
    stand.fault = (req, name) => (req.method === "DELETE" && name === stuck ? { status: 409, code: "SnapshotsPresent" } : null);
    const triesOf = () => stand.seen.filter((s) => s.method === "DELETE" && s.name === stuck).length;

    assert.deepEqual(await cleaner.drain(), { deleted: 5, skipped: 1, left: 1, failed: false });
    assert.deepEqual([...stand.blobs.keys()], [stuck]);
    assert.equal(triesOf(), 1, "tried once in the run");
    assert.notEqual(queued()[0].queued_at, "2026-01-01 00:00:00", "put at the back of the queue");
    const refused = () => lines.filter((l) => l.startsWith("WARN PHOTO DELETE REFUSED"));
    assert.equal(refused().length, 1);
    assert.match(refused()[0], new RegExp(`^WARN PHOTO DELETE REFUSED for ${stuck}: Blob Storage refused the photo's deletion \\(HTTP 409, SnapshotsPresent\\)\\. It is skipped and tried again later`));
    assert.ok(lines.includes("Photo deletes: 5 deleted, 1 refused and skipped, 0 dropped from the queue (pointed to again, or not a photo's name), 1 left."));
    assert.ok(!lines.some((l) => l.startsWith("WARN PHOTO DELETE FAILED")), "not taken for the store failing");

    // Asked to drain again with only that name left: one try, not a loop, and not said again.
    await cleaner.kick();
    assert.equal(triesOf(), 2);
    assert.equal(refused().length, 1);
    // Once it can be deleted, it goes.
    stand.fault = null;
    await cleaner.kick();
    assert.equal(cleaner.waiting(), 0);
    assert.equal(stand.blobs.size, 0);
  } finally {
    stand.close();
  }
});

test("as many refusals as skipsPerRun stop the run, and blobs refused at the head of the queue never hold up the rest", async () => {
  const stand = await blobServer();
  try {
    const { db, store } = await withBlobs(stand, Array.from({ length: 6 }, newPhotoName));
    const lines = [];
    const cleaner = makePhotoCleaner({ db, store, deleting: 2, skipsPerRun: 3, pauseMs: 0, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) });
    db.exec("DELETE FROM users WHERE id = 1");
    db.exec("UPDATE photo_deletes SET queued_at = '2026-01-01 00:00:00'");
    const order = db.prepare("SELECT name FROM photo_deletes ORDER BY queued_at, name").all().map((r) => r.name);
    const stuck = new Set(order.slice(0, 3)); // the three at the head
    stand.fault = (req, name) => (req.method === "DELETE" && stuck.has(name) ? { status: 412, code: "LeaseIdMissing" } : null);

    // Three refusals: the run stops, as for a store that refuses everything, and says so once.
    const first = await cleaner.drain();
    assert.equal(first.failed, true);
    assert.equal(first.skipped, 3);
    assert.equal(lines.filter((l) => l.startsWith("WARN PHOTO DELETE FAILED: Blob Storage refused 3 deletions in one run")).length, 1);
    assert.ok(!lines.some((l) => l.startsWith("WARN PHOTO DELETE REFUSED")), "not said one by one when the run stopped on them");
    // They went to the back, so the next run deletes the others before it meets them again.
    const second = await cleaner.drain();
    assert.equal(first.deleted + second.deleted, 3, "every name that can be deleted is deleted");
    assert.deepEqual([...stand.blobs.keys()].sort(), [...stuck].sort());
  } finally {
    stand.close();
  }
});

test("a failure of the store, not of one blob, stops the run at once and keeps the queue: a 404 with no code, the container, the identity", async () => {
  const stand = await blobServer();
  try {
    const { db, store } = await withBlobs(stand, Array.from({ length: 4 }, newPhotoName));
    const cleaner = makePhotoCleaner({ db, store, deleting: 1, pauseMs: 0, log: () => {}, warn: () => {} });
    db.exec("DELETE FROM users WHERE id = 1");
    for (const fault of [
      { status: 404, body: "" },
      { status: 404, code: "ContainerNotFound", header: false },
      { status: 409, code: "ContainerBeingDeleted" },
      { status: 409 },
      { status: 403, code: "AuthorizationPermissionMismatch" },
      { status: 429 },
      { status: 400, code: "InvalidHeaderValue" },
    ]) {
      stand.fault = (req) => (req.method === "DELETE" ? fault : null);
      const sent = stand.count("DELETE");
      assert.deepEqual(await cleaner.drain(), { deleted: 0, skipped: 0, left: 4, failed: true }, JSON.stringify(fault));
      assert.equal(stand.count("DELETE") - sent, 1, `one request, then it stopped: ${JSON.stringify(fault)}`);
    }
    assert.equal(stand.blobs.size, 4);
  } finally {
    stand.close();
  }
});

test("code from before #138 that changes or takes off a photo drops its blob's row, and the blob is queued", () => {
  const db = openDb(":memory:");
  db.exec("INSERT INTO users (name, pass_hash) VALUES ('Ann', 'x')");
  db.exec("INSERT INTO meals (id, user_id, day, title, source) VALUES (1, 1, '2026-12-07', 'a', 'photo'), (2, 1, '2026-12-07', 'b', 'photo')");
  const [a, b] = [newPhotoName(), newPhotoName()];
  db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (1, 1, ?, 10), (2, 1, ?, 10)").run(a, b);
  db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (1, 'tag-a'), (2, 'tag-b')").run();
  // What the code before #138 does when a photo is replaced, and when one is taken off.
  db.prepare("UPDATE meals SET thumb = ? WHERE id = 1").run(jpeg(9));
  db.prepare("UPDATE meals SET thumb = NULL WHERE id = 2").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM photo_blobs").get().n, 0);
  assert.deepEqual(db.prepare("SELECT name FROM photo_deletes ORDER BY name").all().map((r) => r.name), [a, b].sort());
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM photo_tags").get().n, 0);
});

test("the sweep deletes only blobs a while old that no meal points to, a bounded number a page at a time, and never a blob still being saved", async () => {
  let clock = START;
  const stand = await blobServer({ clock: () => clock });
  try {
    const used = newPhotoName();
    const { db, store } = await withBlobs(stand, [used]);
    const orphans = Array.from({ length: 3 }, newPhotoName);
    for (const n of orphans) await store.put(n, jpeg(7));
    stand.blobs.set("not-a-meal-photo.txt", { bytes: Buffer.from("x"), at: clock });
    const lines = [];
    const cleaner = makePhotoCleaner({
      db, store, now: () => clock, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`), sweepPageSize: 2, sweepPages: 5, sweepDeletes: 2,
    });

    // Under an hour old: a blob whose save may still be under way. Kept.
    clock += HOUR - 1000;
    assert.deepEqual(await cleaner.sweep(), { listed: 5, deleted: 0, skipped: 0, failed: false });
    assert.equal(stand.blobs.size, 5);
    assert.equal(lines.at(-1), "Photo sweep: 5 listed, 0 deleted (old enough, and no meal points to them), 0 refused and skipped.");

    // An hour on: the orphans go, two this run (the bound) and the last on the next.
    clock += 2000;
    assert.equal((await cleaner.sweep()).deleted, 2);
    assert.equal((await cleaner.sweep()).deleted, 1);
    assert.deepEqual([...stand.blobs.keys()].sort(), [used, "not-a-meal-photo.txt"].sort(), "the photo in use, and a name the app never gives");
    assert.equal((await cleaner.sweep()).deleted, 0);

    // A failure is said once, and the next sweep works.
    stand.fault = (req) => (req.method === "GET" ? 500 : null);
    assert.equal((await cleaner.sweep()).failed, true);
    assert.equal((await cleaner.sweep()).failed, true);
    assert.equal(lines.filter((l) => l.startsWith("WARN PHOTO SWEEP FAILED")).length, 1);
    stand.fault = null;
    assert.equal((await cleaner.sweep()).failed, false);
    assert.ok(lines.includes("The photo sweep works again."));
  } finally {
    stand.close();
  }
});

test("the sweep skips a blob refused for a reason of its own, deletes the rest, and moves on past a page of refusals", async () => {
  let clock = START;
  const stand = await blobServer({ clock: () => clock });
  try {
    const { db, store } = await withBlobs(stand, []);
    const orphans = Array.from({ length: 9 }, newPhotoName).sort(); // three pages of three
    for (const n of orphans) await store.put(n, jpeg(7));
    const lines = [];
    const cleaner = makePhotoCleaner({
      db, store, now: () => clock, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`), sweepPageSize: 3, sweepPages: 1, skipsPerRun: 2,
    });
    clock += 2 * HOUR;
    // One refused on the first page: skipped, and the others on the page go.
    stand.fault = (req, name) => (req.method === "DELETE" && name === orphans[0] ? { status: 409, code: "BlobImmutableDueToLegalHold" } : null);
    assert.deepEqual(await cleaner.sweep(), { listed: 3, deleted: 2, skipped: 1, failed: false });
    assert.match(lines.find((l) => l.startsWith("WARN PHOTO DELETE REFUSED")), new RegExp(`for ${orphans[0]}: .*BlobImmutableDueToLegalHold`));
    assert.equal(lines.at(-1), "Photo sweep: 3 listed, 2 deleted (old enough, and no meal points to them), 1 refused and skipped.");
    // A page whose blobs are all refused stops the sweep, and the next goes on from the page after.
    stand.fault = (req) => (req.method === "DELETE" ? { status: 409, code: "BlobImmutableDueToPolicy" } : null);
    const stopped = await cleaner.sweep();
    assert.equal(stopped.failed, true);
    assert.equal(stopped.skipped, 2);
    assert.ok(lines.some((l) => l.startsWith("WARN PHOTO SWEEP FAILED: Blob Storage refused 2 deletions in one run")));
    stand.fault = null;
    assert.deepEqual(await cleaner.sweep(), { listed: 3, deleted: 3, skipped: 0, failed: false });
    assert.deepEqual([...stand.blobs.keys()].sort(), [orphans[0], orphans[3], orphans[4], orphans[5]], "the third page, not the second again");
    // Round again from the start: the refused ones go now.
    await cleaner.sweep();
    await cleaner.sweep();
    assert.deepEqual([...stand.blobs.keys()], []);
  } finally {
    stand.close();
  }
});

test("a sweep while a photo is being saved keeps it, and the meal saved after it has its photo", async () => {
  const t = await site({ cleaner: { sweepAgeMs: HOUR } });
  try {
    const ann = await t.person("Ann");
    let release;
    const held = new Promise((r) => (release = r));
    let swept;
    t.blob.afterPut = async () => {
      // The blob is in the container and no meal points to it yet: the sweep runs now.
      swept = await t.app.locals.photoCleaner.sweep();
      await held;
    };
    const saving = ann.save(jpeg(1));
    await until("the sweep", () => swept);
    assert.deepEqual(swept, { listed: 1, deleted: 0, skipped: 0, failed: false });
    t.blob.afterPut = null;
    release();
    const saved = await saving;
    assert.equal(saved.status, 201);
    const at = whereIs(t.db, saved.body.id);
    assert.ok(t.blob.blobs.has(at.name));
    // Days later the meal still points to it, so no sweep takes it.
    t.setClock(START + 72 * HOUR);
    assert.equal((await t.app.locals.photoCleaner.sweep()).deleted, 0);
    assert.equal((await ann.thumb(saved.body.id, at.v)).status, 200);
  } finally {
    t.close();
  }
});

// ---------- every path, with the photo in the database and in Blob Storage ----------

for (const [kind, store] of KINDS) {
  test(`a meal's photo in ${kind} is saved, shown, replaced, taken off and deleted with the meal`, async () => {
    const t = await site({ store });
    try {
      const ann = await t.person("Ann");
      const first = jpeg(1);
      const saved = await ann.save(first);
      assert.equal(saved.status, 201);
      const id = saved.body.id;
      let at = whereIs(t.db, id);
      assert.equal(at.v, photoTag(first));
      if (store) {
        assert.equal(at.thumb, null, "no bytes in the database");
        assert.match(at.name, PHOTO_NAME);
        assert.equal(at.bytes, first.length);
        assert.deepEqual(t.blob.blobs.get(at.name).bytes, first);
      } else {
        assert.deepEqual(at.thumb, first);
        assert.equal(at.name, null);
      }
      const day = (await ann.call("GET", "/api/days/2026-12-07")).body.meals;
      assert.deepEqual(day.map((m) => [m.thumb_v, m.has_thumb]), [[photoTag(first), true]]);

      // Its address: kept a year under its tag, asked about each time without one.
      const shown = await ann.thumb(id, at.v);
      assert.equal(shown.status, 200);
      assert.deepEqual(shown.body, first);
      assert.equal(shown.headers.get("content-type"), "image/jpeg");
      assert.equal(shown.headers.get("cache-control"), "private, max-age=31536000, immutable");
      assert.equal(shown.headers.get("etag"), `"${at.v}"`);
      assert.equal((await ann.thumb(id)).headers.get("cache-control"), "private, no-cache");
      const gets = store ? t.blob.count("GET") : 0;
      const again = await ann.thumb(id, at.v, { "If-None-Match": `"${at.v}"` });
      assert.equal(again.status, 304);
      assert.equal(again.headers.get("etag"), `"${at.v}"`);
      assert.equal((await ann.thumb(id, "AAAAAAAAAAAAAAAA")).status, 404, "another photo's tag");
      if (store) assert.equal(t.blob.count("GET"), gets, "neither the 304 nor the 404 fetched the photo");

      // Replaced: the old address is gone, and so is the old blob.
      const second = jpeg(2);
      const old = at;
      assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: dataUrl(second) }))).status, 200);
      await t.cleaned();
      at = whereIs(t.db, id);
      assert.equal(at.v, photoTag(second));
      assert.equal((await ann.thumb(id, old.v)).status, 404);
      assert.deepEqual((await ann.thumb(id, at.v)).body, second);
      if (store) {
        assert.notEqual(at.name, old.name);
        assert.deepEqual([...t.blob.blobs.keys()], [at.name]);
      }
      // An edit that leaves the photo alone keeps it.
      assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ title: "Late lunch" }))).status, 200);
      assert.deepEqual(whereIs(t.db, id), at);

      // Taken off.
      assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: null }))).status, 200);
      await t.cleaned();
      assert.equal((await ann.thumb(id, at.v)).status, 404);
      assert.equal((await ann.call("GET", "/api/days/2026-12-07")).body.meals[0].has_thumb, false);
      if (store) assert.equal(t.blob.blobs.size, 0);

      // A new photo, and the meal deleted.
      const third = await ann.save(jpeg(3));
      const thirdAt = whereIs(t.db, third.body.id);
      if (store) assert.equal(t.blob.blobs.size, 1);
      assert.equal((await ann.call("DELETE", `/api/meals/${third.body.id}`)).status, 200);
      await t.cleaned();
      assert.equal((await ann.thumb(third.body.id)).status, 404);
      if (store) assert.equal(t.blob.blobs.size, 0);
      assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_deletes").get().n, 0);
      // The id is given out again; the same photo saved again gets a new name, never one from the id.
      const fourth = await ann.save(jpeg(3));
      assert.equal(fourth.body.id, third.body.id);
      if (store) assert.notEqual(whereIs(t.db, fourth.body.id).name, thirdAt.name);
    } finally {
      t.close();
    }
  });

  test(`a meal logged again shares the photo in ${kind}, which goes only with the last meal that uses it`, async () => {
    const t = await site({ store });
    try {
      const ann = await t.person("Ann");
      const bytes = jpeg(4);
      const a = (await ann.save(bytes)).body.id;
      const copy = await ann.save(null, { thumb_from: a });
      assert.equal(copy.status, 201);
      const b = copy.body.id;
      const [atA, atB] = [whereIs(t.db, a), whereIs(t.db, b)];
      assert.equal(atB.v, atA.v);
      assert.equal(atB.name, atA.name, "the same blob, not a copy of it");
      if (store) assert.equal(t.blob.count("PUT"), 1);
      assert.deepEqual((await ann.thumb(b, atB.v)).body, bytes);

      assert.equal((await ann.call("DELETE", `/api/meals/${a}`)).status, 200);
      await t.cleaned();
      assert.deepEqual((await ann.thumb(b, atB.v)).body, bytes, "still there for the copy");
      if (store) assert.equal(t.blob.blobs.size, 1);
      assert.equal((await ann.call("DELETE", `/api/meals/${b}`)).status, 200);
      await t.cleaned();
      if (store) assert.equal(t.blob.blobs.size, 0);
    } finally {
      t.close();
    }
  });

  test(`an account's photos in ${kind} go with it, and nobody else's do`, async () => {
    const t = await site({ store, cleaner: { deletesPerRun: 2, deleting: 1 } });
    try {
      const ann = await t.person("Ann");
      const ben = await t.person("Ben");
      const anns = [];
      for (let i = 0; i < 4; i++) anns.push((await ann.save(jpeg(10 + i))).body.id);
      await ann.save(null, { thumb_from: anns[0] });
      const bens = (await ben.save(jpeg(20))).body.id;
      const bensAt = whereIs(t.db, bens);
      const said = await quiet(async () => {
        assert.equal((await ann.call("DELETE", "/api/me", { password: "longenough" })).status, 200);
      });
      assert.match(said.join("\n"), /Account deleted/);
      // The rows went at once; the photos follow, a run of two at a time.
      assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").get(ann.id).n, 0);
      assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_blobs WHERE user_id = ?").get(ann.id).n, 0);
      await quiet(() => t.cleaned());
      assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_deletes").get().n, 0);
      if (store) assert.deepEqual([...t.blob.blobs.keys()], [bensAt.name]);
      assert.deepEqual((await ben.thumb(bens, bensAt.v)).body, jpeg(20));
    } finally {
      t.close();
    }
  });

  test(`the photo limit counts every photo once and takes the oldest off, with new photos in ${kind}`, async () => {
    const t = await site({ store, limits: { photoBytes: 2500 } });
    try {
      const ann = await t.person("Ann");
      // A photo from before the store, in the database, on the oldest day.
      const { lastInsertRowid: oldest } = t.db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-12-01', 'old', 'photo', ?)").run(ann.id, jpeg(30));
      t.db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(oldest, photoTag(jpeg(30)));
      const second = await ann.save(jpeg(31), { day: "2026-12-02" });
      assert.equal(second.body.photos_removed, 0, "2,000 bytes");
      const third = await ann.save(jpeg(32), { day: "2026-12-03" });
      assert.equal(third.body.photos_removed, 1, "3,000 bytes: the oldest goes");
      assert.equal(whereIs(t.db, oldest).thumb, null);
      assert.equal(whereIs(t.db, oldest).v, null);
      const secondAt = whereIs(t.db, second.body.id);
      const fourth = await ann.save(jpeg(33), { day: "2026-12-04" });
      assert.equal(fourth.body.photos_removed, 1, "the second photo goes now");
      await t.cleaned();
      assert.equal(whereIs(t.db, second.body.id).v, null);
      if (store) {
        assert.ok(!t.blob.blobs.has(secondAt.name), "its blob was deleted");
        assert.equal(t.blob.blobs.size, 2);
      }
      // An edit that adds a photo makes room the same way, and never takes the meal's own.
      const editAdds = await ann.call("PUT", `/api/meals/${third.body.id}`, meal({ day: "2026-12-03", thumb: dataUrl(jpeg(34, 2400)) }));
      assert.equal(editAdds.body.photos_removed, 1);
      await t.cleaned();
      assert.equal(whereIs(t.db, third.body.id).v, photoTag(jpeg(34, 2400)));
      if (store) assert.equal(t.blob.blobs.size, 1);
    } finally {
      t.close();
    }
  });

  test(`the photos download and the data export have every photo, with new photos in ${kind}`, async () => {
    const t = await site({ store });
    try {
      const ann = await t.person("Ann");
      const ben = await t.person("Ben");
      const { lastInsertRowid: old } = t.db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-12-01', 'old', 'photo', ?)").run(ann.id, jpeg(40));
      const a = (await ann.save(jpeg(41), { day: "2026-12-02" })).body.id;
      const b = (await ann.save(jpeg(42), { day: "2026-12-03" })).body.id;
      const none = (await ann.save(null, { day: "2026-12-04" })).body.id;
      const copy = (await ann.save(null, { day: "2026-12-05", thumb_from: a })).body.id;
      await ben.save(jpeg(43));

      const zip = await ann.call("GET", "/api/export/photos");
      assert.equal(zip.status, 200);
      assert.deepEqual(zipEntries(zip.body).map((e) => [e.name, e.data.toString("hex")]), [
        [`2026-12-01-meal-${old}.jpg`, jpeg(40).toString("hex")],
        [`2026-12-02-meal-${a}.jpg`, jpeg(41).toString("hex")],
        [`2026-12-03-meal-${b}.jpg`, jpeg(42).toString("hex")],
        [`2026-12-05-meal-${copy}.jpg`, jpeg(41).toString("hex")],
      ]);
      const data = await ann.call("GET", "/api/export");
      assert.equal(data.status, 200);
      assert.deepEqual(Object.fromEntries(data.body.meals.map((m) => [m.id, m.photo])), {
        [old]: `2026-12-01-meal-${old}.jpg`, [a]: `2026-12-02-meal-${a}.jpg`, [b]: `2026-12-03-meal-${b}.jpg`, [none]: null, [copy]: `2026-12-05-meal-${copy}.jpg`,
      });
      // The size check before a download counts each photo once, wherever it is.
      const head = await ann.call("HEAD", "/api/export/photos");
      assert.equal(head.status, 200);
    } finally {
      t.close();
    }
  });
}

// ---------- Blob Storage failing ----------

test("a photo save the store fails saves nothing and says so, and an edit it fails leaves the meal as it was", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const kept = (await ann.save(jpeg(1))).body.id;
    const keptAt = whereIs(t.db, kept);
    t.blob.fault = (req) => (req.method === "PUT" ? 500 : null);
    const said = await quiet(async () => {
      for (let i = 0; i < 3; i++) {
        const refused = await ann.save(jpeg(2));
        assert.equal(refused.status, 503);
        assert.equal(refused.body.error, "Your photo could not be stored just now, so the meal was not saved. Please try again in a minute.");
      }
      const edit = await ann.call("PUT", `/api/meals/${kept}`, meal({ title: "Changed", thumb: dataUrl(jpeg(3)) }));
      assert.equal(edit.status, 503);
    });
    assert.equal(said.filter((l) => l.startsWith("PHOTO UPLOAD FAILED")).length, 1, "said once a minute, not once a save");
    assert.ok(!said.join("\n").includes(TOKEN));
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, 1, "no meal saved");
    assert.deepEqual(whereIs(t.db, kept), keptAt);
    assert.equal(t.db.prepare("SELECT title FROM meals WHERE id = ?").get(kept).title, "Lunch");
    // A meal with no photo needs no store, and saves.
    assert.equal((await ann.save(null)).status, 201);
  } finally {
    t.close();
  }
});

test("a save whose transaction fails after its upload leaves no blob: deleted at once, or by the sweep when that fails too", async () => {
  const t = await site({ limits: { mealsPerDay: 2 } });
  try {
    const ann = await t.person("Ann");
    await ann.save(null);
    // While the photo is uploaded, the day fills up: the transaction refuses the meal.
    const fillDay = () => t.db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (?, '2026-12-07', 'x', 'manual')").run(ann.id);
    t.blob.afterPut = async () => {
      t.blob.afterPut = null;
      fillDay();
    };
    const refused = await ann.save(jpeg(5));
    assert.equal(refused.status, 429);
    assert.equal(t.blob.count("PUT"), 1, "it was uploaded");
    await until("the blob deleted", () => t.blob.blobs.size === 0);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_blobs").get().n, 0);

    // The same, with the deletion failing too: the blob is left, and the sweep takes it once it is an hour old.
    t.db.prepare("DELETE FROM meals WHERE title = 'x'").run();
    t.blob.afterPut = async () => {
      t.blob.afterPut = null;
      fillDay();
    };
    t.blob.fault = (req) => (req.method === "DELETE" ? 500 : null);
    const warning = /PHOTO NOT DELETED after a save that failed \(the sweep will delete it\)/;
    const said = await quiet(async (lines) => {
      assert.equal((await ann.save(jpeg(6))).status, 429);
      // The deletion is not waited for, and the store has the DELETE before the server has its answer: wait for the line.
      await until("the warning of the failed deletion", () => lines.some((line) => warning.test(line)));
    });
    assert.match(said.join("\n"), warning);
    assert.equal(t.blob.count("DELETE"), 2, "tried at once, both times");
    t.blob.fault = null;
    assert.equal(t.blob.blobs.size, 1);
    t.setClock(START + HOUR / 2);
    assert.equal((await t.app.locals.photoCleaner.sweep()).deleted, 0, "half an hour old: kept");
    t.setClock(START + HOUR + 1000);
    await quiet(async () => assert.equal((await t.app.locals.photoCleaner.sweep()).deleted, 1));
    assert.equal(t.blob.blobs.size, 0);
  } finally {
    t.close();
  }
});

test("a refused save, new or an edit, is answered while the store has yet to answer the deletion of its upload", async () => {
  const t = await site({ limits: { mealsPerDay: 2 } });
  let release;
  let saving;
  try {
    const ann = await t.person("Ann");
    const { id } = (await ann.save(null)).body;
    const fillDay = () => t.db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (?, '2026-12-07', 'x', 'manual')").run(ann.id);
    const deleteMeal = () => t.db.prepare("DELETE FROM meals WHERE id = ?").run(id);
    const edit = () => ann.call("PUT", `/api/meals/${id}`, meal({ thumb: dataUrl(jpeg(6)) }));
    // What happens while the photo is uploaded makes the save's transaction refuse it.
    for (const [what, save, meanwhile, status] of [["a new meal", () => ann.save(jpeg(5)), fillDay, 429], ["an edit", edit, deleteMeal, 404]]) {
      t.blob.afterPut = async () => {
        t.blob.afterPut = null;
        meanwhile();
      };
      const held = new Promise((resolve) => (release = resolve));
      t.blob.fault = (req) => (req.method === "DELETE" ? held : null);
      const deletes = t.blob.count("DELETE");
      let refused = null;
      saving = save().then((r) => (refused = r));
      // Ten seconds is only how long a failure takes: the deletion is held until after the answer.
      await until(`the answer to ${what} while the deletion is held`, () => refused, 10_000);
      assert.equal(refused.status, status, what);
      await until(`the deletion asked for after ${what}`, () => t.blob.count("DELETE") === deletes + 1, 10_000);
      assert.equal(t.blob.blobs.size, 1, `${what}: uploaded, and not deleted yet`);
      release();
      await until(`the upload of ${what} deleted`, () => t.blob.blobs.size === 0);
    }
  } finally {
    release?.();
    await saving?.catch(() => {});
    t.close();
  }
});

test("an account deleted while its photo is uploaded saves nothing and keeps no blob", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    t.blob.afterPut = async () => {
      t.blob.afterPut = null;
      t.db.prepare("DELETE FROM users WHERE id = ?").run(ann.id);
    };
    const res = await ann.save(jpeg(7));
    assert.equal(res.status, 401);
    await until("the blob deleted", () => t.blob.blobs.size === 0);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM meals").get().n, 0);
  } finally {
    t.close();
  }
});

test("a meal deleted while its blob cannot be: the meal is gone at once, and the blob goes when the store is back", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const id = (await ann.save(jpeg(8))).body.id;
    const { name } = whereIs(t.db, id);
    t.blob.fault = (req) => (req.method === "DELETE" ? 503 : null);
    await quiet(async () => {
      assert.equal((await ann.call("DELETE", `/api/meals/${id}`)).status, 200);
      await t.cleaned();
    });
    assert.equal(whereIs(t.db, id), undefined);
    assert.deepEqual(t.db.prepare("SELECT name FROM photo_deletes").all().map((r) => r.name), [name]);
    assert.ok(t.blob.blobs.has(name));
    t.blob.fault = null;
    await quiet(() => t.cleaned()); // what the minute's tick does
    assert.ok(!t.blob.blobs.has(name));
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_deletes").get().n, 0);
  } finally {
    t.close();
  }
});

test("a photo's address answers 503 (not kept) when the store fails or is slow, and 404 when its blob is gone or is not its photo", async () => {
  const t = await site({ timeouts: { get: 300 } });
  try {
    const ann = await t.person("Ann");
    const id = (await ann.save(jpeg(9))).body.id;
    const at = whereIs(t.db, id);
    const said = await quiet(async () => {
      t.blob.fault = (req) => (req.method === "GET" ? 500 : null);
      const failed = await ann.thumb(id, at.v);
      assert.equal(failed.status, 503);
      assert.equal(failed.headers.get("cache-control"), "no-store");
      assert.equal(failed.body.error, "That photo could not be fetched just now. Please try again in a minute.");
      t.blob.fault = (req) => (req.method === "GET" ? new Promise(() => {}) : null);
      const started = Date.now();
      assert.equal((await ann.thumb(id, at.v)).status, 503);
      assert.ok(Date.now() - started < 3000, "given up at the time limit");
      t.blob.fault = null;
      assert.equal((await ann.thumb(id, at.v)).status, 200, "and works again");

      // Not the photo the meal was saved with: never served under its address.
      t.blob.blobs.get(at.name).bytes = jpeg(99);
      assert.equal((await ann.thumb(id, at.v)).status, 404);
      // Gone from the store behind the app's back.
      t.blob.blobs.delete(at.name);
      assert.equal((await ann.thumb(id, at.v)).status, 404);
    });
    assert.equal(said.filter((l) => l.startsWith("PHOTO READ FAILED")).length, 1, "said once a minute");
    assert.match(said.join("\n"), new RegExp(`PHOTO MISMATCH: meal ${id}'s photo ${at.name}`));
    assert.match(said.join("\n"), new RegExp(`PHOTO MISSING: meal ${id}'s photo ${at.name} is not in Blob Storage`));
    assert.ok(!said.join("\n").includes(TOKEN));
  } finally {
    t.close();
  }
});

test("a photos download the store fails before its first byte is a 503 that uses no place; a photo missing from the store is left out", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const a = (await ann.save(jpeg(11))).body.id;
    const b = (await ann.save(jpeg(12))).body.id;
    t.blob.fault = (req) => (req.method === "GET" ? 500 : null);
    await quiet(async () => {
      const failed = await ann.call("GET", "/api/export/photos");
      assert.equal(failed.status, 503);
      assert.equal(failed.body.error, "Your photos could not be fetched just now. Please try again in a few minutes.");
    });
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM export_days").get().n, 0, "the place came back");
    t.blob.fault = null;
    t.blob.blobs.delete(whereIs(t.db, a).name);
    const said = await quiet(async () => {
      const zip = await ann.call("GET", "/api/export/photos");
      assert.equal(zip.status, 200);
      assert.deepEqual(zipEntries(zip.body).map((e) => e.name), [`2026-12-07-meal-${b}.jpg`]);
    });
    assert.match(said.join("\n"), /PHOTO MISSING: meal \d+'s photo .* left out of a download/);
  } finally {
    t.close();
  }
});

test("a meal whose photo is in the database is served from there with a store, and one in Blob Storage answers 503 without one", async () => {
  const stand = await blobServer();
  const db = openDb(":memory:");
  const withStore = await site({ db, stand });
  const without = await site({ db, store: false });
  try {
    const ann = await withStore.person("Ann");
    const inBlob = (await ann.save(jpeg(13))).body.id;
    // A photo from before the store, and one copied to Blob Storage that keeps its database copy.
    const { lastInsertRowid: inDb } = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-12-07', 'old', 'photo', ?)").run(ann.id, jpeg(14));
    db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(inDb, photoTag(jpeg(14)));
    const both = newPhotoName();
    stand.blobs.set(both, { bytes: jpeg(14), at: START });
    db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, ?, ?, 1000)").run(inDb, ann.id, both);
    const gets = stand.count("GET");
    assert.deepEqual((await ann.thumb(inDb, photoTag(jpeg(14)))).body, jpeg(14));
    assert.equal(stand.count("GET"), gets, "read from the database");

    // The same database without the setting: the database's photos are served, the others are a 503.
    const signedIn = await fetch(`${without.base}/api/login`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ann", password: "longenough" }),
    });
    const cookie = signedIn.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
    const thumb = (id) => fetch(`${without.base}/api/meals/${id}/thumb`, { headers: { cookie } });
    assert.equal((await thumb(inDb)).status, 200);
    await quiet(async () => assert.equal((await thumb(inBlob)).status, 503));
  } finally {
    withStore.close();
    without.close();
    stand.close();
  }
});

test("a full database refuses a new photo before uploading it, and still takes an edit that swaps or keeps one", async () => {
  const stand = await blobServer();
  const db = openDb(":memory:");
  const room = await site({ db, stand });
  try {
    const ann = await room.person("Ann");
    const withPhoto = (await ann.save(jpeg(15))).body.id;
    const noPhoto = (await ann.save(null)).body.id;
    const full = await site({ db, stand, limits: { dbWarnBytes: 1, dbFullBytes: 1 } });
    try {
      const login = await fetch(`${full.base}/api/login`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ann", password: "longenough" }),
      });
      const cookie = login.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0];
      const call = async (method, url, body) => {
        const res = await fetch(full.base + url, { method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      };
      const puts = stand.count("PUT");
      assert.equal((await call("POST", "/api/meals", meal({ thumb: dataUrl(jpeg(16)) }))).status, 507);
      assert.equal((await call("PUT", `/api/meals/${noPhoto}`, meal({ thumb: dataUrl(jpeg(17)) }))).status, 507, "a meal that gains a photo grows");
      assert.equal(stand.count("PUT"), puts, "neither was uploaded");
      // One photo in Blob Storage for another: the database holds no more than it did.
      const swapped = await call("PUT", `/api/meals/${withPhoto}`, meal({ thumb: dataUrl(jpeg(18)) }));
      assert.equal(swapped.status, 200);
      assert.equal(whereIs(db, withPhoto).v, photoTag(jpeg(18)));
      assert.equal((await call("PUT", `/api/meals/${withPhoto}`, meal({ title: "Lunch" }))).status, 200);
    } finally {
      full.close();
    }
  } finally {
    room.close();
    stand.close();
  }
});

// ---------- one person, another's photo ----------

test("one person never reaches another's photo in Blob Storage, even when a meal's id is given out again during an upload", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const ben = await t.person("Ben");
    const anns = (await ann.save(jpeg(20))).body.id;
    const at = whereIs(t.db, anns);
    assert.equal((await ben.thumb(anns, at.v)).status, 404);
    assert.equal((await ben.thumb(anns)).status, 404);
    assert.equal((await ben.save(null, { thumb_from: anns })).status, 404);
    assert.equal((await ben.call("PUT", `/api/meals/${anns}`, meal({ thumb: dataUrl(jpeg(21)) }))).status, 404);
    assert.equal((await ben.call("PUT", `/api/meals/${anns}`, meal({ thumb: null }))).status, 404);
    assert.equal((await ben.call("DELETE", `/api/meals/${anns}`)).status, 404);
    const bensZip = await ben.call("GET", "/api/export/photos");
    assert.deepEqual(zipEntries(bensZip.body), []);
    assert.deepEqual(t.blob.blobs.get(at.name).bytes, jpeg(20));
    assert.deepEqual((await ann.thumb(anns, at.v)).body, jpeg(20));

    // Ann edits her newest meal with a new photo. While it uploads, she deletes the meal (another
    // tab), and Ben's next meal is given its id. Her edit must not land on Ben's meal.
    const newest = (await ann.save(null)).body.id;
    let bens;
    t.blob.afterPut = async () => {
      t.blob.afterPut = null;
      assert.equal((await ann.call("DELETE", `/api/meals/${newest}`)).status, 200);
      bens = (await ben.save(null)).body.id;
    };
    const edit = await ann.call("PUT", `/api/meals/${newest}`, meal({ title: "Ann's", thumb: dataUrl(jpeg(22)) }));
    assert.equal(bens, newest, "the id was given out again");
    assert.equal(edit.status, 404);
    const bensMeal = t.db.prepare("SELECT user_id, title FROM meals WHERE id = ?").get(bens);
    assert.deepEqual({ ...bensMeal }, { user_id: ben.id, title: "Lunch" });
    assert.equal(whereIs(t.db, bens).name, null);
    assert.equal(whereIs(t.db, bens).v, null);
    await until("Ann's upload deleted", () => t.blob.blobs.size === 1);
  } finally {
    t.close();
  }
});

// ---------- slice 2: moving the photos already in the database (photo-move.js) ----------

/** Meals of `userId` whose photos are in the database, saved before the store and tagged as the app tags them: their ids. */
function databasePhotos(db, userId, photos) {
  return photos.map((bytes) => {
    const { lastInsertRowid } = db
      .prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-12-07', 'Old', 'photo', ?)")
      .run(userId, bytes);
    db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(lastInsertRowid, photoTag(bytes));
    return Number(lastInsertRowid);
  });
}
/** A log to read back: `lines`, and the `log` and `warn` that write to it. */
const heard = () => {
  const lines = [];
  return { lines, log: (l) => lines.push(l), warn: (l) => lines.push(`WARN ${l}`) };
};
/** The meals that point at this blob name. */
const named = (db, name) => db.prepare("SELECT COUNT(*) AS n FROM photo_blobs WHERE name = ?").get(name).n;

test("the move copies each photo in the database to Blob Storage, a few a run, keeps the database copy, and changes nothing a person sees", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const photos = [1, 2, 3, 4, 5].map((seed) => jpeg(seed, 2000 + seed));
    const ids = databasePhotos(t.db, ann.id, photos);
    const seen = async () => ({
      day: (await ann.call("GET", "/api/days/2026-12-07")).body,
      totals: { ...t.db.prepare(PHOTO_TOTALS).get({ user_id: ann.id }) },
      shown: await Promise.all(ids.map(async (id, i) => {
        const r = await ann.thumb(id, photoTag(photos[i]));
        return [r.status, r.headers.get("etag"), r.headers.get("cache-control"), r.body];
      })),
    });
    const before = await seen();
    const { lines, log, warn } = heard();
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, movesPerRun: 2, log, warn });
    const puts = () => t.blob.count("PUT");

    assert.deepEqual(await mover.run(), { moved: 2, cannot: 0, changed: 0, left: 3, failed: false, idle: false });
    assert.equal(puts(), 2, "two uploads in a run of two");
    assert.deepEqual(await mover.run(), { moved: 2, cannot: 0, changed: 0, left: 1, failed: false, idle: false });
    assert.deepEqual(await mover.run(), { moved: 1, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.deepEqual(lines, [
      "Photo move: 2 moved, 0 cannot be moved, 0 changed or deleted meanwhile, 3 left.",
      "Photo move: 2 moved, 0 cannot be moved, 0 changed or deleted meanwhile, 1 left.",
      "Photo move: 1 moved, 0 cannot be moved, 0 changed or deleted meanwhile, 0 left.",
      "Photo move: finished, 0 left; 5 meals' photos are in Blob Storage.",
    ]);
    // Nothing left: no upload, and nothing said again.
    assert.deepEqual(await mover.run(), { moved: 0, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.equal(puts(), 5);
    assert.equal(lines.length, 4);

    for (const [i, id] of ids.entries()) {
      const at = whereIs(t.db, id);
      assert.deepEqual(at.thumb, photos[i], "the database copy is kept");
      assert.match(at.name, PHOTO_NAME);
      assert.equal(at.bytes, photos[i].length);
      assert.equal(at.v, photoTag(photos[i]));
      assert.deepEqual(t.blob.blobs.get(at.name).bytes, photos[i]);
    }
    // What the person sees, and the limit's count, are the same; the photos are still served from the database.
    const gets = t.blob.count("GET");
    assert.deepEqual(await seen(), before);
    assert.equal(t.blob.count("GET"), gets, "no photo was fetched from Blob Storage");
    // A sweep hours later keeps every moved photo: each is named by its row.
    t.setClock(START + 3 * HOUR);
    assert.equal((await t.app.locals.photoCleaner.sweep()).deleted, 0);
    assert.equal(t.blob.blobs.size, 5);
    // After a restart the move goes on from the database: nothing is moved twice.
    const restarted = makePhotoMover({ db: t.db, store: t.photoStore, log, warn });
    assert.equal((await restarted.run()).moved, 0);
    assert.equal(lines.at(-1), "Photo move: finished, 0 left; 5 meals' photos are in Blob Storage.");
    assert.equal(puts(), 5);
    // A moved photo goes with its meal, from both places.
    const gone = whereIs(t.db, ids[0]).name;
    assert.equal((await ann.call("DELETE", `/api/meals/${ids[0]}`)).status, 200);
    await t.cleaned();
    assert.ok(!t.blob.blobs.has(gone));
  } finally {
    t.close();
  }
});

test("a photo whose meal changes during its upload is never pointed to: a new photo, a new photo saved by a server without the store, the photo taken off, the meal deleted, the account deleted, the id given to someone else", async () => {
  const scenarios = {
    "a new photo": async ({ ann, id }) => assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: dataUrl(jpeg(9)) }))).status, 200),
    // Saved as a server without the store saves it (during a deploy, two servers run at once).
    "a new photo in the database": async ({ t, id }) => {
      t.db.prepare("UPDATE meals SET thumb = ? WHERE id = ?").run(jpeg(8), id);
      t.db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(id, photoTag(jpeg(8)));
    },
    "the photo taken off": async ({ ann, id }) => assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: null }))).status, 200),
    "the meal deleted": async ({ ann, id }) => assert.equal((await ann.call("DELETE", `/api/meals/${id}`)).status, 200),
    "the account deleted": async ({ ann }) => assert.equal((await ann.call("DELETE", "/api/me", { password: "longenough" })).status, 200),
    // The meal deleted and its id given to Ben's meal, with the very same photo: only its owner differs.
    "the id given to someone else": async ({ t, ben, id, bytes }) => {
      t.db.prepare("DELETE FROM meals WHERE id = ?").run(id);
      databasePhotos(t.db, ben.id, [bytes]);
      assert.equal(t.db.prepare("SELECT user_id FROM meals WHERE id = ?").get(id).user_id, ben.id);
    },
  };
  for (const [what, change] of Object.entries(scenarios)) {
    const t = await site();
    try {
      const ann = await t.person("Ann");
      const ben = await t.person("Ben");
      const bytes = jpeg(3);
      const [id] = databasePhotos(t.db, ann.id, [bytes]);
      const { lines, log, warn } = heard();
      const mover = makePhotoMover({ db: t.db, store: t.photoStore, log, warn });
      let uploaded = null;
      t.blob.afterPut = async (name) => {
        t.blob.afterPut = null; // the change's own upload goes through as usual
        uploaded = name;
        await change({ t, ann, ben, id, bytes });
      };
      const run = await mover.run();
      assert.equal(run.moved, 0, what);
      assert.equal(run.changed, 1, what);
      assert.equal(run.failed, false, what);
      assert.match(uploaded, PHOTO_NAME);
      assert.equal(named(t.db, uploaded), 0, `${what}: nothing points to the moved copy`);
      assert.ok(!t.blob.blobs.has(uploaded), `${what}: the moved copy is deleted at once`);
      assert.ok(lines.includes(`Photo move: 0 moved, 0 cannot be moved, 1 changed or deleted meanwhile, ${run.left} left.`), what);
      if (what === "a new photo") {
        const at = whereIs(t.db, id);
        assert.equal(at.v, photoTag(jpeg(9)));
        assert.deepEqual(t.blob.blobs.get(at.name).bytes, jpeg(9), "the new photo is kept");
      }
      if (what === "the id given to someone else") {
        assert.deepEqual(whereIs(t.db, id).thumb, bytes, "Ben's photo stays in the database");
        assert.equal(run.left, 1, "Ben's photo is moved on a later run, as his");
        assert.equal((await mover.run()).moved, 1);
        assert.equal(t.db.prepare("SELECT user_id FROM photo_blobs WHERE meal_id = ?").get(id).user_id, ben.id);
      } else if (what === "a new photo in the database") {
        assert.equal(run.left, 1, "the new photo is moved on a later run");
        assert.equal((await mover.run()).moved, 1);
        const at = whereIs(t.db, id);
        assert.equal(at.v, photoTag(jpeg(8)));
        assert.deepEqual(t.blob.blobs.get(at.name).bytes, jpeg(8), "its blob is the new photo");
      } else {
        assert.equal(run.left, 0, what);
      }
    } finally {
      t.close();
    }
  }
});

test("a store that fails stops the move for the run and says so once, and a photo read back wrong is never pointed to", async () => {
  const t = await site({ timeouts: { get: 300 } });
  try {
    const ann = await t.person("Ann");
    const ids = databasePhotos(t.db, ann.id, [jpeg(1), jpeg(2), jpeg(3)]);
    const { lines, log, warn } = heard();
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, log, warn });
    const failures = () => lines.filter((l) => l.startsWith("WARN PHOTO MOVE FAILED"));

    // The upload refused: one request, then the run stops.
    t.blob.fault = (req) => (req.method === "PUT" ? 500 : null);
    assert.deepEqual(await mover.run(), { moved: 0, cannot: 0, changed: 0, left: 3, failed: true, idle: false });
    assert.equal(t.blob.count("PUT"), 1);
    await mover.run();
    assert.equal(t.blob.count("PUT"), 2);
    assert.equal(failures().length, 1, "said once while it keeps failing");
    assert.match(failures()[0], /^WARN PHOTO MOVE FAILED on meal \d+'s photo: Blob Storage refused the photo's upload \(HTTP 500\)\. 3 photos are still only in the database; tried again in a minute, from the next one\.$/);

    // The read-back fails or does not answer: the copy is deleted, and nothing points to it.
    for (const fault of [() => 500, () => new Promise(() => {})]) {
      t.blob.fault = (req) => (req.method === "GET" ? fault() : null);
      const run = await mover.run();
      assert.equal(run.failed, true);
      assert.equal(run.moved, 0);
      await until("the copy deleted", () => t.blob.blobs.size === 0);
    }
    // Read back as other bytes than were sent: never pointed to.
    t.blob.fault = null;
    t.blob.afterPut = (name) => t.blob.blobs.get(name).bytes.fill(0x21);
    assert.equal((await mover.run()).failed, true);
    assert.equal(t.blob.blobs.size, 0);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM photo_blobs").get().n, 0);
    assert.equal(failures().length, 1);

    // Working again: said so, and the photos move.
    t.blob.afterPut = null;
    assert.deepEqual(await mover.run(), { moved: 3, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.ok(lines.includes("Photo moves work again."));
    assert.equal(lines.at(-1), "Photo move: finished, 0 left; 3 meals' photos are in Blob Storage.");
    for (const id of ids) assert.ok(t.blob.blobs.has(whereIs(t.db, id).name));
    for (const l of lines) assert.ok(!l.includes(TOKEN));
  } finally {
    t.close();
  }
});

test("a photo that cannot be moved is said once and left in the database, the others move, and then the move stops", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const big = jpeg(4, 1024 * 1024 + 1);
    const [untagged, mistagged, tooBig, ...good] = databasePhotos(t.db, ann.id, [jpeg(1), jpeg(2), big, jpeg(5), jpeg(6)]);
    t.db.prepare("DELETE FROM photo_tags WHERE meal_id = ?").run(untagged);
    t.db.prepare("UPDATE photo_tags SET v = 'AAAAAAAAAAAAAAAA' WHERE meal_id = ?").run(mistagged);
    const { lines, log, warn } = heard();
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, movesPerRun: 2, log, warn });

    assert.deepEqual(await mover.run(), { moved: 0, cannot: 2, changed: 0, left: 5, failed: false, idle: false });
    assert.deepEqual(await mover.run(), { moved: 1, cannot: 1, changed: 0, left: 4, failed: false, idle: false });
    assert.deepEqual(await mover.run(), { moved: 1, cannot: 0, changed: 0, left: 3, failed: false, idle: false });
    assert.deepEqual(await mover.run(), { moved: 0, cannot: 0, changed: 0, left: 3, failed: false, idle: true });
    assert.deepEqual(await mover.run(), { moved: 0, cannot: 0, changed: 0, left: 3, failed: false, idle: true });
    const cannot = lines.filter((l) => l.startsWith("WARN Photo move:"));
    assert.deepEqual(cannot, [
      `WARN Photo move: meal ${untagged}'s photo cannot be moved, because it has no tag yet, which it is given at the next start. It stays in the database.`,
      `WARN Photo move: meal ${mistagged}'s photo cannot be moved, because its stored tag is not its photo's. It stays in the database.`,
      `WARN Photo move: meal ${tooBig}'s photo cannot be moved, because it is ${big.length} bytes, more than a photo in Blob Storage is read back. It stays in the database.`,
    ]);
    assert.equal(lines.filter((l) => l.startsWith("Photo move: stopped")).length, 1, "said once");
    assert.ok(lines.includes("Photo move: stopped, 3 left that cannot be moved (said above), which stay in the database; 2 meals' photos are in Blob Storage."));
    assert.equal(t.blob.count("PUT"), 2, "only the two that can be moved were sent");
    for (const id of good) assert.ok(whereIs(t.db, id).name);
    for (const id of [untagged, mistagged, tooBig]) assert.equal(whereIs(t.db, id).name, null);
  } finally {
    t.close();
  }
});

test("with no store there is no move, and a move holds no statement open while it uploads", async () => {
  const off = await site({ store: false });
  try {
    assert.equal(off.app.locals.photoMover, null);
    assert.equal(off.app.locals.photoCleaner, null);
  } finally {
    off.close();
  }
  const t = await site();
  const copy = path.join(os.tmpdir(), `snapandlog-move-${process.pid}.db`);
  try {
    const ann = await t.person("Ann");
    databasePhotos(t.db, ann.id, [jpeg(1), jpeg(2)]);
    assert.ok(t.app.locals.photoMover, "made with the store, for index.js to schedule");
    let release;
    const held = new Promise((r) => (release = r));
    let during = null;
    t.blob.afterPut = async () => {
      t.blob.afterPut = null;
      // An upload under way: what the backup does, and a person's write, both work now.
      fs.rmSync(copy, { force: true });
      t.db.prepare("VACUUM INTO ?").run(copy);
      during = (await ann.call("PUT", "/api/weights/2026-12-07", { weight_lb: 150 })).status;
      await held;
    };
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, log: () => {}, warn: () => {} });
    const running = mover.run();
    await until("the writes during the upload", () => during !== null);
    assert.ok(fs.statSync(copy).size > 0);
    assert.equal(during, 200);
    release();
    assert.equal((await running).moved, 2);
  } finally {
    fs.rmSync(copy, { force: true });
    t.close();
  }
});

test("a photo the store refuses every time never holds up the photos after it, and its line names the meal", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [stuck, ...rest] = databasePhotos(t.db, ann.id, [jpeg(1, 999), jpeg(2), jpeg(3), jpeg(4)]);
    // The store refuses this one photo's upload, known by its size, whatever its name.
    let refuse = true;
    t.blob.fault = (req) => (refuse && req.method === "PUT" && req.headers["content-length"] === "999" ? 400 : null);
    const { lines, log, warn } = heard();
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, movesPerRun: 2, log, warn });
    assert.deepEqual(await mover.run(), { moved: 0, cannot: 0, changed: 0, left: 4, failed: true, idle: false });
    assert.match(lines[0], new RegExp(`^WARN PHOTO MOVE FAILED on meal ${stuck}'s photo: Blob Storage refused the photo's upload \\(HTTP 400\\)\\.`));
    // The next runs start after it, so the others move.
    assert.equal((await mover.run()).moved, 2);
    assert.equal((await mover.run()).moved, 1);
    for (const id of rest) assert.ok(whereIs(t.db, id).name, `meal ${id} moved`);
    assert.equal(whereIs(t.db, stuck).name, null);
    refuse = false;
    assert.equal((await mover.run()).moved, 1, "moved once the store takes it");
  } finally {
    t.close();
  }
});

test("a photo that cannot be moved is known by its photo, not its meal's id: the id given to a new photo is moved", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [wrong, good] = databasePhotos(t.db, ann.id, [jpeg(1), jpeg(2)]);
    t.db.prepare("UPDATE photo_tags SET v = 'AAAAAAAAAAAAAAAA' WHERE meal_id = ?").run(wrong);
    const { lines, log, warn } = heard();
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, log, warn });
    assert.deepEqual(await mover.run(), { moved: 1, cannot: 1, changed: 0, left: 1, failed: false, idle: false });
    assert.equal((await mover.run()).idle, true);
    assert.ok(lines.some((l) => l.startsWith("Photo move: stopped")));
    // Meal `wrong` is deleted, and a server without the store saves a new photo that gets its id.
    t.db.prepare("DELETE FROM meals WHERE id = ?").run(wrong);
    t.db.prepare("INSERT INTO meals (id, user_id, day, title, source, thumb) VALUES (?, ?, '2026-12-07', 'New', 'photo', ?)").run(wrong, ann.id, jpeg(5));
    t.db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(wrong, photoTag(jpeg(5)));
    assert.deepEqual(await mover.run(), { moved: 1, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.equal(lines.at(-1), "Photo move: finished, 0 left; 2 meals' photos are in Blob Storage.");
    assert.ok(whereIs(t.db, good).name);
  } finally {
    t.close();
  }
});

// ---------- the token, renewed ahead of time ----------

const NINE = Date.parse("2026-12-08T09:00:00Z");
/** A site whose store keeps its token fresh by a timer the test fires: { t, timers, lines, signIns, clock }. */
async function renewingSite(identity = null) {
  const signIns = { n: 0 };
  const clock = { at: NINE };
  const timers = [];
  const { lines, log, warn } = heard();
  // Unless `identity` answers instead, each token runs out an hour after it is given.
  const t = await site({
    storeWith: { signIns, expiresOn: () => Math.floor((clock.at + HOUR) / 1000), identity },
    storeMore: { now: () => clock.at, setTimer: (fn, ms) => timers.push({ fn, ms }), log, warn },
  });
  return { t, timers, lines, signIns, clock };
}

test("the token is renewed ahead of time: after the start check, no save or photo waits for a sign-in, across its expiry too", async () => {
  const { t, timers, lines, signIns, clock } = await renewingSite();
  try {
    // As index.js does at start: the check, then the renewal, which joins the check's sign-in.
    const checked = checkPhotoStore(t.photoStore, { log: () => {}, warn: () => {} });
    t.photoStore.keepSignedIn();
    t.photoStore.keepSignedIn(); // once only
    assert.equal(await checked, true);
    await until("the renewal's timer", () => timers.length === 1);
    assert.equal(signIns.n, 1, "the check and the renewal shared one sign-in");
    // Due 10 minutes before the token runs out (5 before its last use); expires_on is whole seconds.
    const near = (ms, want) => assert.ok(Math.abs(ms - want) <= 1000, `${ms} is not about ${want}`);
    near(timers[0].ms, 50 * 60_000);
    const ann = await t.person("Ann");
    const first = (await ann.save(jpeg(1))).body.id;
    assert.deepEqual((await ann.thumb(first, photoTag(jpeg(1)))).body, jpeg(1));
    assert.equal(signIns.n, 1, "the save and the view asked for no token");
    // When it is due, the timer gets a new token and sets itself for the next.
    clock.at += timers[0].ms;
    await timers.shift().fn();
    assert.equal(signIns.n, 2);
    assert.equal(timers.length, 1);
    near(timers[0].ms, 50 * 60_000);
    // Past the first token's last use, saves and views use the new one and still sign in to nothing.
    clock.at += 6 * 60_000;
    const second = (await ann.save(jpeg(2))).body.id;
    assert.deepEqual((await ann.thumb(second, photoTag(jpeg(2)))).body, jpeg(2));
    assert.equal(signIns.n, 2);
    assert.deepEqual(lines, []);
  } finally {
    t.close();
  }
});

test("a renewal that fails is said once and tried again less often, and saves go on with the old token while it lasts", async () => {
  let down = false;
  let given = null;
  const identity = () => (down ? new Response("down", { status: 500 }) : Response.json({ access_token: TOKEN, expires_on: String(given()) }));
  const { t, timers, lines, signIns, clock } = await renewingSite(identity);
  given = () => Math.floor((clock.at + HOUR) / 1000);
  try {
    t.photoStore.keepSignedIn();
    await until("the first sign-in", () => timers.length === 1);
    const ann = await t.person("Ann");
    // Due, and the host refuses every sign-in from now on.
    clock.at += timers[0].ms;
    timers[0].ms = 0;
    down = true;
    const waits = [];
    for (let failed = 1; failed <= 5; failed++) {
      clock.at += timers[0].ms;
      await timers.shift().fn();
      waits.push(timers[0].ms);
      // Each try failed, and a save made meanwhile works, with the old token and no sign-in of its own.
      const before = signIns.n;
      assert.ok((await ann.save(jpeg(failed))).body.id, `a save after ${failed} failed renewals`);
      assert.equal(signIns.n, before);
    }
    assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 300_000]);
    assert.deepEqual(lines, [
      "WARN PHOTO STORE SIGN-IN FAILED, renewing its token ahead of time: The sign-in to Blob Storage failed: The host refused a storage sign-in (HTTP 500). The token in hand is used for 5 min more; tried again in 15 s, then less often.",
    ]);
    // The host answers again: the next try renews it, and says so.
    down = false;
    clock.at += timers[0].ms;
    await timers.shift().fn();
    assert.equal(lines.at(-1), "Photo store: its sign-in to Blob Storage works again, after 5 failed tries.");
    const before = signIns.n;
    assert.ok((await ann.save(jpeg(9))).body.id);
    assert.equal(signIns.n, before);
    for (const l of lines) assert.ok(!l.includes(TOKEN));
  } finally {
    t.close();
  }
});

test("after a failed renewal, a request that signs in for itself is said at the renewal's next try, which asks for no token", async () => {
  let down = false;
  let given = null;
  const identity = () => (down ? new Response("down", { status: 500 }) : Response.json({ access_token: TOKEN, expires_on: String(given()) }));
  const { t, timers, lines, signIns, clock } = await renewingSite(identity);
  given = () => Math.floor((clock.at + HOUR) / 1000);
  try {
    t.photoStore.keepSignedIn();
    await until("the first sign-in", () => timers.length === 1);
    const ann = await t.person("Ann");
    // Due, and the host refuses.
    clock.at += timers[0].ms;
    down = true;
    await timers.shift().fn();
    assert.equal(timers[0].ms, 15_000);
    // Past the old token's last use, the host answers again, and a save signs in for itself.
    clock.at += 6 * 60_000;
    down = false;
    const before = signIns.n;
    assert.ok((await ann.save(jpeg(1))).body.id);
    assert.equal(signIns.n, before + 1);
    // The renewal's next try finds that token, says so, and waits for it to be due.
    await timers.shift().fn();
    assert.equal(signIns.n, before + 1);
    assert.equal(lines.length, 2);
    assert.equal(lines[1], "Photo store: its sign-in to Blob Storage works again, after 1 failed try.");
    assert.ok(Math.abs(timers[0].ms - 50 * 60_000) <= 1000, `${timers[0].ms}`);
  } finally {
    t.close();
  }
});

test("a token the host gives close to running out is never renewed in a tight loop", async () => {
  let given = null;
  const identity = () => Response.json({ access_token: TOKEN, expires_on: String(given()) });
  const { t, timers, signIns, clock } = await renewingSite(identity);
  given = () => Math.floor((clock.at + 2 * 60_000) / 1000); // two minutes: past its last use already
  try {
    t.photoStore.keepSignedIn();
    await until("the first sign-in", () => timers.length === 1);
    assert.equal(timers[0].ms, 60_000);
    clock.at += 60_000;
    await timers.shift().fn();
    assert.deepEqual([signIns.n, timers[0].ms], [2, 60_000]);
  } finally {
    t.close();
  }
});

// Past setTimeout's limit (2^31 - 1 ms, about 24.8 days) Node fires a timer at once and warns, so an
// uncapped wait made the renewal fire every millisecond, for ever (review of #314).
const LONG_TOKENS = {
  "60 days ahead": (at) => String(Math.floor((at + 60 * 24 * HOUR) / 1000)),
  "in milliseconds": (at) => String(at + HOUR),
  "so far ahead that it runs out at Infinity": () => "1e306",
};

test("a token that lasts weeks, or an expires_on in milliseconds, never sets the renewal's timer past an hour, on any path", async () => {
  for (const [what, expiresOn] of Object.entries(LONG_TOKENS)) {
    const identity = () => Response.json({ access_token: TOKEN, expires_on: expiresOn(clock.at) });
    const { t, timers, signIns, clock } = await renewingSite(identity);
    try {
      t.photoStore.keepSignedIn();
      await until("the first sign-in", () => timers.length === 1);
      assert.equal(timers[0].ms, RENEW_MOST_MS, `after the sign-in, ${what}`);
      // An hour on, the token is not due yet: it looks again in an hour, and signs in to nothing.
      for (let hour = 1; hour <= 3; hour++) {
        clock.at += timers[0].ms;
        await timers.shift().fn();
        assert.equal(timers[0].ms, RENEW_MOST_MS, `${hour} h on, ${what}`);
      }
      assert.equal(signIns.n, 1, what);
    } finally {
      t.close();
    }
  }
});

test("with real timers, a token that lasts weeks or an expires_on in milliseconds does not spin the renewal or warn of an overflow", async () => {
  for (const [what, expiresOn] of Object.entries(LONG_TOKENS)) {
    const warnings = [];
    const heardWarning = (w) => warnings.push(w.name);
    process.on("warning", heardWarning);
    const set = []; // every time the renewal sets its timer, which it does again each time it fires
    const signIns = { n: 0 };
    const t = await site({
      storeWith: { signIns, identity: () => Response.json({ access_token: TOKEN, expires_on: expiresOn(Date.now()) }) },
      storeMore: { setTimer: (fn, ms) => (set.push(ms), setTimeout(fn, ms).unref()) },
    });
    try {
      t.photoStore.keepSignedIn();
      await until("the first sign-in", () => set.length === 1);
      // A spinning timer fires every millisecond or so (every ~16 ms on Windows) in this window.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(set, [RENEW_MOST_MS], `set once and not fired since, ${what}`);
      assert.equal(signIns.n, 1, what);
    } finally {
      process.off("warning", heardWarning);
      t.close();
    }
    assert.ok(!warnings.includes("TimeoutOverflowWarning"), `${what}: ${warnings.join(", ")}`);
  }
});

// ---------- slice 3: clearing the database copies (photo-clear.js) ----------

/** Meals of `userId` whose photos were in the database and have been moved: their ids. */
async function movedPhotos(t, userId, photos) {
  const ids = databasePhotos(t.db, userId, photos);
  const mover = makePhotoMover({ db: t.db, store: t.photoStore, movesPerRun: 1000, log: () => {}, warn: () => {} });
  assert.equal((await mover.run()).left, 0);
  for (const id of ids) assert.ok(whereIs(t.db, id).name && whereIs(t.db, id).thumb);
  return ids;
}
/** A clearing for this site, with its log. */
function clearingOf(t, over = {}) {
  const { lines, log, warn } = heard();
  const clearer = makePhotoClearer({ db: t.db, store: t.photoStore, log, warn, ...over });
  return { lines, clearer };
}
const queuedNames = (db) => db.prepare("SELECT name FROM photo_deletes ORDER BY name").all().map((r) => r.name);

test("the clearing reads each blob back, clears the database copy only when it is the same photo, and a person sees the same, now from Blob Storage", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const ben = await t.person("Ben");
    const ids = await movedPhotos(t, ann.id, [1, 2, 3, 4].map((seed) => jpeg(seed, 1500 + seed)));
    const [bens] = await movedPhotos(t, ben.id, [jpeg(9)]);
    // Logged again after the move: it shares the first one's blob, and has a database copy too.
    const copy = (await ann.save(null, { thumb_from: ids[0] })).body.id;
    assert.equal(whereIs(t.db, copy).name, whereIs(t.db, ids[0]).name);
    const mine = [...ids, copy];
    const names = Object.fromEntries([...mine, bens].map((id) => [id, whereIs(t.db, id)]));

    const seen = async () => {
      const views = [];
      for (const [who, list] of [[ann, mine], [ben, [bens]]]) {
        for (const id of list) {
          const v = whereIs(t.db, id).v;
          const answers = [await who.thumb(id), await who.thumb(id, v)];
          const held = await who.thumb(id, v, { "If-None-Match": `"${v}"` });
          views.push([id, ...answers.map((r) => [r.status, r.headers.get("etag"), r.headers.get("cache-control"), r.headers.get("content-type"), r.body.toString("hex")]), held.status, held.headers.get("etag")]);
        }
      }
      const zip = await ann.call("GET", "/api/export/photos");
      const data = await ann.call("GET", "/api/export");
      return {
        days: [(await ann.call("GET", "/api/days/2026-12-07")).body, (await ben.call("GET", "/api/days/2026-12-07")).body],
        totals: [ann.id, ben.id].map((u) => ({ ...t.db.prepare(PHOTO_TOTALS).get({ user_id: u }) })),
        views,
        zip: [zip.status, zipEntries(zip.body).map((e) => [e.name, e.data.toString("hex")])],
        json: [data.status, data.body.meals],
      };
    };
    const readBacks = t.blob.count("GET"); // the move's
    const before = await seen();
    assert.equal(before.views.length, 6);
    assert.equal(t.blob.count("GET"), readBacks, "with a database copy, nothing is read from the store");

    const { lines, clearer } = clearingOf(t, { clearsPerRun: 2 });
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 0, changed: 0, left: 4, failed: false, idle: false });
    assert.equal(t.blob.count("GET"), readBacks + 2, "each blob read back before its copy is cleared");
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 0, changed: 0, left: 2, failed: false, idle: false });
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.deepEqual(lines, [
      "Photo copies cleared: 2 cleared, 0 to be copied again (blob missing or not the photo), 0 kept, 0 changed or deleted meanwhile, 4 left.",
      "Photo copies cleared: 2 cleared, 0 to be copied again (blob missing or not the photo), 0 kept, 0 changed or deleted meanwhile, 2 left.",
      "Photo copies cleared: 2 cleared, 0 to be copied again (blob missing or not the photo), 0 kept, 0 changed or deleted meanwhile, 0 left.",
      "Photo copies cleared: finished, 6 cleared, 0 left.",
    ]);
    // Each meal points at the same blob, with the same tag and size, and has no database copy; nothing waits to be deleted.
    for (const [id, was] of Object.entries(names)) assert.deepEqual(whereIs(t.db, Number(id)), { ...was, thumb: null });
    assert.deepEqual(queuedNames(t.db), []);
    assert.equal(t.blob.blobs.size, 5);
    // Nothing left: no request, and nothing said.
    const requests = t.blob.seen.length;
    assert.equal((await clearer.run()).idle, true);
    assert.equal(t.blob.seen.length, requests);
    assert.equal(lines.length, 4);

    // What a person sees and is counted for is the same, now read from the store.
    assert.deepEqual(await seen(), before);
    assert.ok(t.blob.count("GET") >= readBacks + 6 + 12, "the photos came from the store");
    // The drain and the sweep keep every blob a meal names.
    await t.cleaned();
    t.setClock(START + 3 * HOUR);
    assert.equal((await t.app.locals.photoCleaner.sweep()).deleted, 0);
    assert.equal(t.blob.blobs.size, 5);

    // Logged again from a cleared meal: shares its blob.
    const again = (await ann.save(null, { thumb_from: ids[1] })).body.id;
    assert.equal(whereIs(t.db, again).name, names[ids[1]].name);
    assert.deepEqual((await ann.thumb(again, names[ids[1]].v)).body, jpeg(2, 1502));
    // An edit that leaves the photo alone keeps it.
    assert.equal((await ann.call("PUT", `/api/meals/${ids[2]}`, meal({ title: "Supper" }))).status, 200);
    assert.deepEqual(whereIs(t.db, ids[2]), { ...names[ids[2]], thumb: null });
    // Replaced: the old blob goes. Taken off: its blob goes.
    assert.equal((await ann.call("PUT", `/api/meals/${ids[2]}`, meal({ thumb: dataUrl(jpeg(7)) }))).status, 200);
    assert.equal((await ann.call("PUT", `/api/meals/${ids[3]}`, meal({ thumb: null }))).status, 200);
    await t.cleaned();
    assert.ok(!t.blob.blobs.has(names[ids[2]].name));
    assert.ok(!t.blob.blobs.has(names[ids[3]].name));
    assert.deepEqual((await ann.thumb(ids[2], photoTag(jpeg(7)))).body, jpeg(7));
    // Deleted: its blob goes, unless another meal shares it.
    assert.equal((await ann.call("DELETE", `/api/meals/${ids[0]}`)).status, 200);
    await t.cleaned();
    assert.ok(t.blob.blobs.has(names[ids[0]].name), "the copy still uses it");
    assert.equal((await ann.call("DELETE", `/api/meals/${copy}`)).status, 200);
    await t.cleaned();
    assert.ok(!t.blob.blobs.has(names[ids[0]].name));
    // The account deleted: all of Ann's blobs go, and none of Ben's.
    await quiet(async () => assert.equal((await ann.call("DELETE", "/api/me", { password: "longenough" })).status, 200));
    await quiet(() => t.cleaned());
    assert.deepEqual([...t.blob.blobs.keys()], [names[bens].name]);
    assert.deepEqual((await ben.thumb(bens, names[bens].v)).body, jpeg(9));
  } finally {
    t.close();
  }
});

test("the photo limit counts a cleared photo once, at its size, and takes it off like any other", async () => {
  const t = await site({ limits: { photoBytes: 3000 } });
  try {
    const ann = await t.person("Ann");
    const [oldest, next] = await movedPhotos(t, ann.id, [jpeg(1), jpeg(2)]);
    const { clearer } = clearingOf(t);
    assert.equal((await clearer.run()).cleared, 2);
    assert.deepEqual({ ...t.db.prepare(PHOTO_TOTALS).get({ user_id: ann.id }) }, { n: 2, bytes: 2000 });
    const oldestName = whereIs(t.db, oldest).name;
    const saved = await ann.save(jpeg(3, 1500));
    assert.equal(saved.body.photos_removed, 1, "3,500 bytes: the oldest goes");
    await t.cleaned();
    assert.equal(whereIs(t.db, oldest).name, null);
    assert.ok(!t.blob.blobs.has(oldestName));
    assert.ok(whereIs(t.db, next).name);
  } finally {
    t.close();
  }
});

test("a blob that is missing or is not the photo is never cleared over: the photo is copied there again, once a start, then kept in the database", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [gone, wrong, fine, twice, untrusted] = await movedPhotos(t, ann.id, [1, 2, 3, 4, 5].map((s) => jpeg(s)));
    const was = (id) => whereIs(t.db, id);
    const [goneName, wrongName, twiceName] = [was(gone).name, was(wrong).name, was(twice).name];
    // As after a backup put back that names a blob deleted since, and a blob that is not its photo.
    t.blob.blobs.delete(goneName);
    t.blob.blobs.get(wrongName).bytes = jpeg(2).fill(0x21, 100);
    t.blob.blobs.delete(twiceName);
    // A database copy that is not the photo its tag names: neither copy is trusted, so both are left.
    t.db.prepare("UPDATE photo_tags SET v = 'AAAAAAAAAAAAAAAA' WHERE meal_id = ?").run(untrusted);

    const { lines, clearer } = clearingOf(t);
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, log: () => {}, warn: () => {} });
    assert.deepEqual(await clearer.run(), { cleared: 1, recopied: 3, cannot: 1, changed: 0, left: 4, failed: false, idle: false });
    assert.deepEqual(lines.filter((l) => l.startsWith("WARN")), [
      `WARN Photo copies cleared: meal ${gone}'s photo in Blob Storage (${goneName}) is missing, so its database copy is kept and the move copies it there again.`,
      `WARN Photo copies cleared: meal ${wrong}'s photo in Blob Storage (${wrongName}) is not the photo, so its database copy is kept and the move copies it there again.`,
      `WARN Photo copies cleared: meal ${twice}'s photo in Blob Storage (${twiceName}) is missing, so its database copy is kept and the move copies it there again.`,
      `WARN Photo copies cleared: meal ${untrusted}'s photo keeps its database copy, because its database copy is not the photo its tag names. It is tried again at the next start.`,
    ]);
    for (const id of [gone, wrong, twice, untrusted]) assert.ok(was(id).thumb, `meal ${id} keeps its database copy`);
    assert.equal(was(fine).thumb, null);
    // The wrong blob is deleted, and the move copies the three again from their database copies.
    await t.cleaned();
    assert.ok(!t.blob.blobs.has(wrongName));
    assert.deepEqual(queuedNames(t.db), []);
    assert.equal((await mover.run()).moved, 3);
    assert.equal(lines.filter((l) => l.startsWith("Photo copies cleared: finished")).length, 0, "not finished while the move has work it was given");
    // The copy of one goes missing again: it is never cleared over, and never copied a third time.
    t.blob.blobs.delete(was(twice).name);
    const puts = t.blob.count("PUT");
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 1, changed: 0, left: 2, failed: false, idle: false });
    assert.ok(lines.includes(`WARN Photo copies cleared: meal ${twice}'s photo keeps its database copy, because its blob is missing again after it was copied there again. It is tried again at the next start.`));
    assert.deepEqual(await clearer.run(), { cleared: 0, recopied: 0, cannot: 0, changed: 0, left: 2, failed: false, idle: true });
    assert.equal(lines.at(-1), "Photo copies cleared: stopped, 3 cleared, 2 photos left in the database: 2 that keep their copy there until the next start (said above).");
    assert.equal((await mover.run()).moved, 0);
    assert.equal(t.blob.count("PUT"), puts);
    for (const id of [twice, untrusted]) assert.ok(was(id).thumb);
    for (const id of [gone, wrong]) {
      assert.equal(was(id).thumb, null);
      assert.deepEqual(t.blob.blobs.get(was(id).name).bytes, jpeg(id === gone ? 1 : 2));
    }
  } finally {
    t.close();
  }
});

test("a meal that changes while its blob is read is never cleared, and the drain then deletes only what no meal names", async () => {
  const scenarios = {
    "a new photo": async ({ ann, id }) => assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: dataUrl(jpeg(8)) }))).status, 200),
    "a new photo saved by a server without the store": async ({ t, id }) => {
      t.db.prepare("UPDATE meals SET thumb = ? WHERE id = ?").run(jpeg(8), id);
      t.db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(id, photoTag(jpeg(8)));
    },
    "the photo taken off": async ({ ann, id }) => assert.equal((await ann.call("PUT", `/api/meals/${id}`, meal({ thumb: null }))).status, 200),
    "the meal deleted": async ({ ann, id }) => assert.equal((await ann.call("DELETE", `/api/meals/${id}`)).status, 200),
    "the account deleted": async ({ ann }) => assert.equal((await ann.call("DELETE", "/api/me", { password: "longenough" })).status, 200),
    // Not a state the app makes: the meal gone, and its id and blob taken by Ben's meal with the very same photo.
    "the id and the blob given to someone else": async ({ t, ben, id, name }) => giveAway(t, id, name, ben.id, ben.id),
    // Not a state the app makes either: as above, with the row still in Ann's name, so only the meal's person differs.
    "the id given to someone else, its row still Ann's": async ({ t, ann, ben, id, name }) => giveAway(t, id, name, ben.id, ann.id),
  };
  function giveAway(t, id, name, mealUser, rowUser) {
    t.db.prepare("DELETE FROM meals WHERE id = ?").run(id);
    t.db.prepare("INSERT INTO meals (id, user_id, day, title, source, thumb) VALUES (?, ?, '2026-12-07', 'Ben', 'photo', ?)").run(id, mealUser, jpeg(3));
    t.db.prepare("INSERT INTO photo_tags (meal_id, v) VALUES (?, ?)").run(id, photoTag(jpeg(3)));
    t.db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, ?, ?, ?)").run(id, rowUser, name, jpeg(3).length);
    t.db.prepare("DELETE FROM photo_deletes WHERE name = ?").run(name);
  }
  for (const [what, change] of Object.entries(scenarios)) {
    const t = await site();
    try {
      const ann = await t.person("Ann");
      const ben = await t.person("Ben");
      const [id] = await movedPhotos(t, ann.id, [jpeg(3)]);
      const { name } = whereIs(t.db, id);
      // While the clearing reads the blob, the meal changes, and the drain runs.
      let fired = false;
      t.blob.fault = async (req, asked) => {
        if (req.method !== "GET" || asked !== name || fired) return null;
        fired = true;
        await quiet(() => change({ t, ann, ben, id, name }));
        await quiet(() => t.cleaned());
        return null;
      };
      const { clearer } = clearingOf(t);
      let run;
      await quiet(async () => (run = await clearer.run()));
      assert.ok(fired, what);
      assert.equal(run.changed, 1, what);
      assert.equal(run.cleared, 0, what);
      // Never cleared over: what is there is the change, as it made it.
      const at = whereIs(t.db, id);
      const expected = {
        "a new photo": () => assert.deepEqual([at.thumb, at.v, at.name === name], [null, photoTag(jpeg(8)), false]),
        "a new photo saved by a server without the store": () => assert.deepEqual([at.thumb, at.v, at.name], [jpeg(8), photoTag(jpeg(8)), null]),
        "the photo taken off": () => assert.deepEqual([at.thumb, at.v, at.name], [null, null, null]),
        "the meal deleted": () => assert.equal(at, undefined),
        "the account deleted": () => assert.equal(at, undefined),
        "the id and the blob given to someone else": () => assert.deepEqual([at.thumb, at.name], [jpeg(3), name]),
        "the id given to someone else, its row still Ann's": () => assert.deepEqual([at.thumb, at.name], [jpeg(3), name]),
      };
      expected[what]();
      // Whatever names a blob, the blob is there; what nothing names is gone.
      t.blob.fault = null;
      await quiet(() => t.cleaned());
      for (const { name: n } of t.db.prepare("SELECT name FROM photo_blobs").all()) assert.ok(t.blob.blobs.has(n), `${what}: ${n} is named and there`);
      assert.deepEqual(queuedNames(t.db), [], what);
      if (what === "a new photo") assert.deepEqual((await ann.thumb(id, photoTag(jpeg(8)))).body, jpeg(8));
      if (what.startsWith("the id")) assert.deepEqual((await ben.thumb(id, photoTag(jpeg(3)))).body, jpeg(3));
    } finally {
      t.close();
    }
  }
});

test("a blob read as missing while a second server clears the same photo: the row is left, so the photo is never lost", async () => {
  // During a deploy two servers run. The other one reads the blob, finds it the photo, and clears
  // the database copy, while this one's read of the same blob comes back 404 BlobNotFound.
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [id] = await movedPhotos(t, ann.id, [jpeg(4)]);
    const was = whereIs(t.db, id);
    const other = clearingOf(t);
    let fired = false;
    t.blob.fault = async (req, asked) => {
      if (req.method !== "GET" || asked !== was.name || fired) return null;
      fired = true;
      assert.equal((await other.clearer.run()).cleared, 1);
      return { status: 404, code: "BlobNotFound" };
    };
    const { lines, clearer } = clearingOf(t);
    assert.deepEqual(await clearer.run(), { cleared: 0, recopied: 0, cannot: 0, changed: 1, left: 0, failed: false, idle: true });
    assert.ok(!lines.some((l) => l.startsWith("WARN")), lines.join(" | "));
    t.blob.fault = null;
    assert.deepEqual(whereIs(t.db, id), { ...was, thumb: null });
    assert.deepEqual(queuedNames(t.db), []);
    await t.cleaned();
    assert.deepEqual((await ann.thumb(id, was.v)).body, jpeg(4));
  } finally {
    t.close();
  }
});

test("finished means no photo is left in the database: one with no copy in Blob Storage makes it stopped, until the move copies it", async () => {
  // The review of #313: after the move, a server without the store saves a photo, and the clearing
  // runs before the move does again.
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const moved = await movedPhotos(t, ann.id, [jpeg(1), jpeg(2)]);
    const [late] = databasePhotos(t.db, ann.id, [jpeg(3)]);
    const { lines, clearer } = clearingOf(t);
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 0, changed: 0, left: 1, failed: false, idle: false });
    assert.deepEqual(await clearer.run(), { cleared: 0, recopied: 0, cannot: 0, changed: 0, left: 1, failed: false, idle: true });
    assert.deepEqual(lines, [
      "Photo copies cleared: 2 cleared, 0 to be copied again (blob missing or not the photo), 0 kept, 0 changed or deleted meanwhile, 1 left.",
      "Photo copies cleared: stopped, 2 cleared, 1 photo left in the database: 1 with no copy in Blob Storage, which the move copies there (its own lines say which it cannot).",
    ]);
    assert.ok(!lines.some((l) => l.includes("finished")));
    for (const id of moved) assert.equal(whereIs(t.db, id).thumb, null);
    // The move copies it, and the clearing then finishes.
    const mover = makePhotoMover({ db: t.db, store: t.photoStore, log: () => {}, warn: () => {} });
    assert.equal((await mover.run()).moved, 1);
    assert.deepEqual(await clearer.run(), { cleared: 1, recopied: 0, cannot: 0, changed: 0, left: 0, failed: false, idle: true });
    assert.equal(lines.at(-1), "Photo copies cleared: finished, 3 cleared, 0 left.");
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE length(thumb) > 0").get().n, 0);
    assert.deepEqual((await ann.thumb(late, photoTag(jpeg(3)))).body, jpeg(3));
  } finally {
    t.close();
  }
});

test("stopped with one photo kept says so in the singular", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [kept] = await movedPhotos(t, ann.id, [jpeg(1)]);
    t.db.prepare("UPDATE photo_tags SET v = 'AAAAAAAAAAAAAAAA' WHERE meal_id = ?").run(kept); // not its photo: kept
    const { lines, clearer } = clearingOf(t);
    await clearer.run();
    await clearer.run();
    assert.equal(lines.at(-1), "Photo copies cleared: stopped, 0 cleared, 1 photo left in the database: 1 that keeps its copy there until the next start (said above).");
  } finally {
    t.close();
  }
});

test("the drain never deletes a blob a cleared meal names, even when the name was queued before or another meal shares it", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [a, b] = await movedPhotos(t, ann.id, [jpeg(1), jpeg(2)]);
    const shared = (await ann.save(null, { thumb_from: a })).body.id;
    const [aName, bName] = [whereIs(t.db, a).name, whereIs(t.db, b).name];
    // b's name waits in the queue already (as a restart between a deletion and its queue row could leave it).
    t.db.prepare("INSERT INTO photo_deletes (name) VALUES (?)").run(bName);
    const { clearer } = clearingOf(t);
    assert.equal((await clearer.run()).cleared, 3);
    assert.deepEqual(queuedNames(t.db), [bName], "a name queued before is left as it was");
    await t.cleaned();
    assert.deepEqual(queuedNames(t.db), [], "the drain drops it: a meal names it");
    assert.ok(t.blob.blobs.has(aName) && t.blob.blobs.has(bName));
    for (const id of [a, b, shared]) assert.equal(whereIs(t.db, id).thumb, null);
    assert.equal(t.blob.count("DELETE"), 0);
  } finally {
    t.close();
  }
});

test("a store that fails stops the clearing for the run, naming the meal, and a blob that cannot be read never holds up the rest", async () => {
  const t = await site();
  try {
    const ann = await t.person("Ann");
    const [stuck, ...rest] = await movedPhotos(t, ann.id, [jpeg(1), jpeg(2), jpeg(3)]);
    const stuckName = whereIs(t.db, stuck).name;
    t.blob.fault = (req, name) => (req.method === "GET" && name === stuckName ? 500 : null);
    const { lines, clearer } = clearingOf(t, { clearsPerRun: 2 });
    assert.deepEqual(await clearer.run(), { cleared: 0, recopied: 0, cannot: 0, changed: 0, left: 3, failed: true, idle: false });
    assert.match(lines[0], new RegExp(`^WARN PHOTO CLEARING FAILED on meal ${stuck}'s photo: Blob Storage refused the photo's read \\(HTTP 500\\)\\. 3 meals' photos are not cleared yet; tried again in a minute, from the next one\\.$`));
    assert.deepEqual(await clearer.run(), { cleared: 2, recopied: 0, cannot: 0, changed: 0, left: 1, failed: false, idle: false });
    assert.ok(lines.includes("Photo clearing works again."));
    assert.equal((await clearer.run()).failed, true);
    assert.deepEqual(whereIs(t.db, stuck).thumb, jpeg(1), "kept while its blob cannot be read");
    for (const id of rest) assert.equal(whereIs(t.db, id).thumb, null);
    // The store whole again.
    t.blob.fault = null;
    assert.equal((await clearer.run()).cleared, 1);
    assert.equal(lines.at(-1), "Photo copies cleared: finished, 3 cleared, 0 left.");
    for (const l of lines) assert.ok(!l.includes(TOKEN));
  } finally {
    t.close();
  }
});

test("with no store there is no clearing, and a clearing holds no statement open while it reads a blob", async () => {
  const off = await site({ store: false });
  try {
    assert.equal(off.app.locals.photoClearer, null);
  } finally {
    off.close();
  }
  const t = await site();
  const copy = path.join(os.tmpdir(), `snapandlog-clear-${process.pid}.db`);
  try {
    const ann = await t.person("Ann");
    await movedPhotos(t, ann.id, [jpeg(1), jpeg(2)]);
    assert.ok(t.app.locals.photoClearer, "made with the store, for index.js to schedule");
    let release;
    const held = new Promise((r) => (release = r));
    let during = null;
    let fired = false;
    t.blob.fault = async (req) => {
      if (req.method !== "GET" || fired) return null;
      fired = true;
      fs.rmSync(copy, { force: true });
      t.db.prepare("VACUUM INTO ?").run(copy);
      during = (await ann.call("PUT", "/api/weights/2026-12-07", { weight_lb: 150 })).status;
      await held;
      return null;
    };
    const { clearer } = clearingOf(t);
    const running = clearer.run();
    await until("the writes during the read", () => during !== null);
    assert.ok(fs.statSync(copy).size > 0);
    assert.equal(during, 200);
    release();
    assert.equal((await running).cleared, 2);
  } finally {
    fs.rmSync(copy, { force: true });
    t.close();
  }
});

test("a cleared database copy is overwritten in the file in the same commit (secure_delete), with no VACUUM", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snapandlog-overwritten-"));
  const file = path.join(dir, "calories.db");
  const t = await site({ db: openDb(file, "DELETE") });
  try {
    const ann = await t.person("Ann");
    // A photo whose bytes cannot be found in the file by chance.
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(Array.from({ length: 30_000 }, (_, i) => (i * 7919 + 13) % 251))]);
    const slice = photo.subarray(10_000, 10_064);
    const [id] = await movedPhotos(t, ann.id, [photo]);
    assert.ok(fs.readFileSync(file).includes(slice), "the search finds the database copy before the clearing");
    const { lines, clearer } = clearingOf(t);
    assert.equal((await clearer.run()).cleared, 1);
    assert.ok(!fs.readFileSync(file).includes(slice), "no part of it is left in the file");
    assert.ok(!lines.some((l) => /VACUUM|compact/i.test(l)));
    // A server started after it finds nothing to do, and says so.
    const restarted = clearingOf(t);
    assert.equal((await restarted.clearer.run()).idle, true);
    assert.deepEqual(restarted.lines, ["Photo copies cleared: finished, 0 cleared, 0 left."]);
    assert.deepEqual((await ann.thumb(id, photoTag(photo))).body, photo);
  } finally {
    t.close();
    t.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- putting back a backup with photos in Blob Storage ----------

test("redo-deletions on a backup whose photos are only in Blob Storage queues a deleted account's photos, and the app deletes them, and only them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snapandlog-redo-"));
  const backupFile = path.join(dir, "calories.db");
  const liveFile = path.join(dir, "before.db");
  const stand = await blobServer();
  try {
    // The backup: Ann, Bo and Cy, each with photos moved and cleared, Bo's logged again once.
    let t = await site({ db: openDb(backupFile, "DELETE"), stand });
    const people = {};
    for (const name of ["Ann", "Bo", "Cy"]) people[name] = await t.person(name);
    const photos = {};
    for (const [i, name] of ["Ann", "Bo", "Cy"].entries()) photos[name] = await movedPhotos(t, people[name].id, [jpeg(10 + i), jpeg(20 + i)]);
    await people.Bo.save(null, { thumb_from: photos.Bo[0] });
    assert.equal((await clearingOf(t).clearer.run()).left, 0);
    const blobsOf = (db, userId) => db.prepare("SELECT DISTINCT name FROM photo_blobs WHERE user_id = ? ORDER BY name").all(userId).map((r) => r.name);
    const bos = blobsOf(t.db, people.Bo.id);
    const kept = [...blobsOf(t.db, people.Ann.id), ...blobsOf(t.db, people.Cy.id)];
    assert.equal(bos.length, 2);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM meals WHERE length(thumb) > 0").get().n, 0, "no photo is in the backup itself");
    t.close();
    t.db.close();
    // The live database since: Bo deleted his account.
    fs.copyFileSync(backupFile, liveFile);
    const live = openDb(liveFile, "DELETE");
    live.prepare("DELETE FROM users WHERE id = ?").run(people.Bo.id);
    live.close();

    const run = spawnSync(process.execPath, ["--no-warnings", fileURLToPath(new URL("../scripts/redo-deletions.mjs", import.meta.url)), backupFile, liveFile, String(people.Bo.id)], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`^Deleted again: 1 \\(id ${people.Bo.id}\\)\\.`));
    const restored = openDb(backupFile, "DELETE");
    assert.deepEqual(queuedNames(restored), [...bos].sort(), "Bo's photos wait to be deleted from Blob Storage");

    // The backup put back and the app started on it: Bo's blobs go, and nobody else's.
    t = await site({ db: restored, stand });
    await quiet(() => t.cleaned());
    assert.deepEqual([...stand.blobs.keys()].sort(), [...kept].sort());
    assert.deepEqual(queuedNames(restored), []);
    for (const name of ["Ann", "Cy"]) {
      for (const id of photos[name]) assert.ok(stand.blobs.has(whereIs(restored, id).name));
    }
    t.close();
    restored.close();
  } finally {
    stand.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
