import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import {
  MIN_SECRET_LENGTH, ORIGIN_HEADER, PROCESS_HEADER, makeOriginCheck, originFromEnv, originSaid, originValueCarried, passedOriginCheck,
} from "../server/origin.js";
import { clientAddress } from "../server/throttle.js";

// The origin check (issue #367): with ORIGIN_SECRET set, only a request carrying it in
// X-Origin-Auth, as this site's Cloudflare zone adds it, is served. With ORIGIN_CHECK=report
// beside it, nothing is refused and /api/version says which value a request carried.

const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };
// As scripts/set-origin-secret.ps1 makes them: 32 random bytes, base64url, 43 characters.
const secret = () => crypto.randomBytes(32).toString("base64url");
const A = secret();
const B = secret();
// Addresses: EDGE is inside Cloudflare's published ranges, ANN and BOB are not (documentation ranges).
const EDGE = "172.64.1.1";
const ANN = "203.0.113.7";
const BOB = "198.51.100.9";
const VALID_UPC = "036000291452";
const PROCESS_ID = /^[0-9a-f]{16}$/;

/**
 * A server set up as in production (behind one trusted proxy), on 127.0.0.1, given `options` for
 * createApp. `ask` sends one request with exactly the headers given, on a connection of its own.
 */
async function serve(options, run) {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes", secureCookies: true, signupsPerDay: 1000, signupsPerVisitor: 1000,
    ...options,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const ask = (method, path, { headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: server.address().port, method, path, headers, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", reject);
      req.end(body);
    });
  /** What /api/version answers a request carrying `value` in the header (none when undefined). */
  const version = async (value) => {
    const res = await ask("GET", "/api/version", { headers: value === undefined ? {} : { [ORIGIN_HEADER]: value } });
    assert.equal(res.status, 200);
    return JSON.parse(res.body);
  };
  /** JSON to a route, from a visitor behind Cloudflare, with the header given (none when undefined). */
  const post = (path, body, { auth, visitor = ANN, cookie } = {}) =>
    ask("POST", path, {
      headers: {
        "Content-Type": "application/json", "X-Forwarded-For": EDGE, "CF-Connecting-IP": visitor,
        ...(auth === undefined ? {} : { [ORIGIN_HEADER]: auth }), ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const quiet = console.log;
  console.log = () => {}; // the server says once how it told visitors apart
  try {
    await run({ ask, version, post, server, port: server.address().port });
  } finally {
    console.log = quiet;
    server.closeAllConnections();
    server.close();
  }
}

/** Every kind of thing the app answers: the page, a versioned file, a static file, a static page, the API, a route with a body. */
const EVERYTHING = [
  ["GET", "/"],
  ["HEAD", "/"],
  ["GET", "/app.js"],
  ["GET", "/icon.svg"],
  ["GET", "/privacy"],
  ["GET", "/api/version"],
  ["GET", "/api/config"],
  ["GET", "/api/me"],
  ["GET", "/robots933456.txt"],
];

// That the connection is closed is proved on a raw connection below: this client asks for that itself.
function assertRefused(res, what) {
  assert.equal(res.status, 403, what);
  assert.equal(res.headers["cache-control"], "no-store", what);
  assert.match(res.headers[PROCESS_HEADER.toLowerCase()], PROCESS_ID, what);
  // Answered before anything else ran: no API header, no cookie, no reason given.
  assert.equal(res.headers["x-front-end-version"], undefined, what);
  assert.equal(res.headers["set-cookie"], undefined, what);
  if (!what.startsWith("HEAD")) assert.equal(res.body, "Forbidden\n", what);
}

test("ORIGIN_SECRET is read as one or two secrets, and a value that cannot be one stops the server, unprinted", () => {
  const secrets = (value) => originFromEnv({ ORIGIN_SECRET: value }).secrets;
  assert.deepEqual(originFromEnv({}), { secrets: [], report: false });
  assert.deepEqual(secrets(""), []);
  assert.deepEqual(secrets("  "), []);
  assert.deepEqual(secrets(A), [A]);
  assert.deepEqual(secrets(` ${A} , ${B} `), [A, B], "spaces around each are not part of it");
  const short = "x".repeat(MIN_SECRET_LENGTH - 1);
  const bad = [
    short,
    `${A},${short}`,
    `${A},${B},${secret()}`, // three
    `${A},`, // an empty second
    `,${A}`,
    `${A.slice(0, 20)} ${A.slice(20)}`, // a space inside
    `${A}é`, // not ASCII
    `${A}\t${B}`,
  ];
  for (const value of bad) {
    assert.throws(
      () => originFromEnv({ ORIGIN_SECRET: value }),
      (err) => {
        assert.match(err.message, /^ORIGIN_SECRET must be one value/);
        for (const part of value.split(/[,\s]/).filter((p) => p.length >= 8)) assert.ok(!err.message.includes(part), "the value is not in the message");
        return true;
      },
    );
  }
  // createApp refuses the same, so no other caller can start a weak check.
  assert.throws(() => createApp({ db: openDb(":memory:"), originSecrets: [short] }), /^Error: ORIGIN_SECRET must be one value/);
  // What the log says at start names how many, never what.
  assert.equal(originSaid({ secrets: [], report: false }), 'ORIGIN_SECRET is not set, so no request is asked for X-Origin-Auth (docs/hosting.md, "The origin check").');
  assert.equal(originSaid({ secrets: [A], report: false }), "ORIGIN_SECRET holds one value: a request without one of them in X-Origin-Auth is refused with 403.");
  for (const report of [false, true]) {
    const said = originSaid({ secrets: [A, B], report });
    assert.ok(!said.includes(A) && !said.includes(B));
  }
});

test("ORIGIN_CHECK is report or nothing: any other value, or report with no secret, stops the server", () => {
  assert.deepEqual(originFromEnv({ ORIGIN_SECRET: A, ORIGIN_CHECK: "report" }), { secrets: [A], report: true });
  assert.deepEqual(originFromEnv({ ORIGIN_SECRET: `${A},${B}`, ORIGIN_CHECK: " report " }), { secrets: [A, B], report: true });
  for (const blank of ["", "  "]) assert.deepEqual(originFromEnv({ ORIGIN_SECRET: A, ORIGIN_CHECK: blank }), { secrets: [A], report: false });
  // A typo must not quietly mean "refuse" or "check nothing".
  for (const value of ["Report", "REPORT", "reprot", "reports", "report,", "report only", "off", "on", "enforce", "0", "1", "true", "false"]) {
    for (const env of [{ ORIGIN_SECRET: A, ORIGIN_CHECK: value }, { ORIGIN_CHECK: value }]) {
      assert.throws(() => originFromEnv(env), /^Error: ORIGIN_CHECK may be report \(nothing is refused; \/api\/version says what each request carried\) or unset\./, value);
    }
  }
  // Report mode with nothing to report on.
  for (const env of [{ ORIGIN_CHECK: "report" }, { ORIGIN_SECRET: "", ORIGIN_CHECK: "report" }, { ORIGIN_SECRET: "  ", ORIGIN_CHECK: "report" }]) {
    assert.throws(() => originFromEnv(env), /^Error: ORIGIN_CHECK=report needs ORIGIN_SECRET/);
  }
  assert.throws(() => createApp({ db: openDb(":memory:"), originReport: true }), /^Error: ORIGIN_CHECK=report needs ORIGIN_SECRET/);
  assert.equal(
    originSaid({ secrets: [A], report: true }),
    "ORIGIN_SECRET holds one value and ORIGIN_CHECK=report: no request is refused, and /api/version says which value a request carried in X-Origin-Auth.",
  );
});

test("server/index.js reads the check's settings first, only through originFromEnv, and gives createApp both", () => {
  // No test starts index.js (it listens on every interface), so its wiring is read from the source.
  const index = readFileSync(new URL("../server/index.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(index, /\nconst env = process\.env;\n(\/\/.*\n)*const origin = originFromEnv\(env\);\n/, "read before anything else starts");
  assert.match(index, /createApp\(\{[\s\S]*\n {2}originSecrets: origin\.secrets,\n {2}originReport: origin\.report,\n\}\);/);
  assert.match(index, /console\.log\(originSaid\(origin\)\);/);
  assert.doesNotMatch(index, /env\s*(\.\s*ORIGIN_|\[\s*["'`]ORIGIN_)/, "ORIGIN_SECRET and ORIGIN_CHECK are read only by originFromEnv");
});

test("with ORIGIN_SECRET set, a request without the right value is refused before anything runs", () =>
  serve({ originSecrets: [A] }, async ({ ask }) => {
    const wrong = {
      none: undefined,
      "a wrong value of the same length": secret(),
      "a value one shorter": A.slice(1),
      "a value one longer": `${A}x`,
      "an empty value": "",
      "the value in other case": A.toUpperCase() === A ? A.toLowerCase() : A.toUpperCase(),
      "the value with a second after it": `${A}, ${B}`,
    };
    for (const [why, value] of Object.entries(wrong)) {
      const headers = { "X-Forwarded-For": EDGE, "CF-Connecting-IP": ANN, ...(value === undefined ? {} : { [ORIGIN_HEADER]: value }) };
      for (const [method, path] of EVERYTHING) assertRefused(await ask(method, path, { headers }), `${method} ${path}, ${why}`);
      // A route that reads a body: refused, not "Bad request.", so its JSON was never parsed.
      const login = await ask("POST", "/api/login", { headers: { ...headers, "Content-Type": "application/json" }, body: "{not json" });
      assertRefused(login, `POST /api/login, ${why}`);
    }
    // With the value, everything is served as before.
    const headers = { "X-Forwarded-For": EDGE, [ORIGIN_HEADER]: A };
    assert.equal((await ask("GET", "/", { headers })).status, 200);
    assert.equal((await ask("GET", "/app.js", { headers })).status, 200);
    assert.equal((await ask("GET", "/icon.svg", { headers })).status, 200);
    assert.equal((await ask("GET", "/privacy", { headers })).status, 200);
    const version = await ask("GET", "/api/version", { headers });
    assert.equal(version.status, 200);
    assert.ok(version.headers["x-front-end-version"]);
    assert.equal("origin" in JSON.parse(version.body), false, "no word on the value outside report mode");
    const bad = await ask("POST", "/api/login", { headers: { ...headers, "Content-Type": "application/json" }, body: "{not json" });
    assert.deepEqual([bad.status, JSON.parse(bad.body)], [400, { error: "Bad request." }]);
  }));

/** A raw HTTP/1.1 connection, which stays open after an answer unless one side says otherwise. */
async function rawConnection(port) {
  const socket = net.connect(port, "127.0.0.1");
  await once(socket, "connect");
  let text = "";
  let waiting = null;
  let closed = false;
  const settle = () => {
    if (!waiting) return;
    const end = text.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(text.slice(0, end).match(/\r\ncontent-length: *(\d+)/i)?.[1] ?? 0);
    if (text.length < end + 4 + length) return;
    const head = text.slice(0, end);
    const body = text.slice(end + 4, end + 4 + length);
    text = text.slice(end + 4 + length);
    const done = waiting;
    waiting = null;
    done({ status: Number(head.split(" ")[1]), head: head.toLowerCase(), body });
  };
  socket.setEncoding("latin1");
  socket.on("data", (chunk) => {
    text += chunk;
    settle();
  });
  const gone = new Promise((resolve) => socket.on("close", () => resolve((closed = true))));
  socket.on("error", () => {});
  return {
    /** Writes `raw` and resolves with the next whole answer. */
    send: (raw) =>
      new Promise((resolve) => {
        waiting = resolve;
        socket.write(raw);
        settle();
      }),
    /** True when the server closed the connection within `ms`. */
    closedWithin: (ms) => Promise.race([gone, new Promise((resolve) => setTimeout(() => resolve(closed), ms))]),
    destroy: () => socket.destroy(),
  };
}

test("a refusal closes the connection, so the rest of a body is never read; a request let through keeps it open", () =>
  serve({ originSecrets: [A] }, async ({ server, port }) => {
    // Idle connections are not closed for being idle while the test watches.
    server.keepAliveTimeout = 60_000;
    // Let through: the same connection answers a second request.
    const kept = await rawConnection(port);
    const ask = `GET /api/version HTTP/1.1\r\nHost: snapandlog.com\r\n${ORIGIN_HEADER}: ${A}\r\n\r\n`;
    assert.equal((await kept.send(ask)).status, 200);
    assert.equal(await kept.closedWithin(300), false, "kept open after an answer let through");
    assert.equal((await kept.send(ask)).status, 200);
    kept.destroy();
    // Refused, no body: the server says it closes the connection, and does, at once.
    const plain = await rawConnection(port);
    const refused = await plain.send("GET /api/version HTTP/1.1\r\nHost: snapandlog.com\r\n\r\n");
    assert.equal(refused.status, 403);
    assert.match(refused.head, /\r\nconnection: close(\r\n|$)/);
    assert.equal(await plain.closedWithin(2000), true, "closed after the refusal");
    // Refused with a kilobyte said to follow and 15 bytes sent: closed, not held open to read the rest.
    const partial = await rawConnection(port);
    const head = `POST /api/login HTTP/1.1\r\nHost: snapandlog.com\r\nContent-Type: application/json\r\nContent-Length: 1000\r\nX-Forwarded-For: ${EDGE}\r\n\r\n`;
    assert.equal((await partial.send(`${head}{"name": "Ann",`)).status, 403);
    assert.equal(await partial.closedWithin(2000), true, "closed with the body unread");
  }));

test("either of two values is served, during a rotation", () =>
  serve({ originSecrets: [A, B] }, async ({ ask }) => {
    for (const value of [A, B]) assert.equal((await ask("GET", "/api/version", { headers: { [ORIGIN_HEADER]: value } })).status, 200);
    for (const value of [`${A},${B}`, `${A}, ${B}`, secret(), ""]) {
      assertRefused(await ask("GET", "/api/version", { headers: { [ORIGIN_HEADER]: value } }), `GET /api/version with ${value.length} characters`);
    }
  }));

test("with ORIGIN_SECRET unset, nothing is asked for, as before", () =>
  serve({}, async ({ ask, version }) => {
    for (const [method, path] of EVERYTHING.filter(([, p]) => !["/api/me", "/robots933456.txt"].includes(p))) {
      assert.equal((await ask(method, path)).status, 200, `${method} ${path}`);
    }
    assert.equal((await ask("GET", "/api/version", { headers: { [ORIGIN_HEADER]: "anything at all" } })).status, 200);
    assert.equal("origin" in (await version(A)), false, "no word on the value with the check off");
  }));

test("in report mode nothing is refused, and /api/version says which value each request carried", async () => {
  // What a server with the check off answers each thing, to compare with.
  const before = {};
  await serve({}, async ({ ask }) => {
    for (const [method, path] of EVERYTHING) before[`${method} ${path}`] = (await ask(method, path)).status;
  });
  await serve({ originSecrets: [A], originReport: true }, async ({ ask, version }) => {
    for (const value of [undefined, secret(), "", `${A}x`, A]) {
      const headers = { "X-Forwarded-For": EDGE, "CF-Connecting-IP": ANN, ...(value === undefined ? {} : { [ORIGIN_HEADER]: value }) };
      for (const [method, path] of EVERYTHING) {
        assert.equal((await ask(method, path, { headers })).status, before[`${method} ${path}`], `${method} ${path}`);
      }
      // A body is read as usual: "Bad request.", not a refusal.
      const bad = await ask("POST", "/api/login", { headers: { ...headers, "Content-Type": "application/json" }, body: "{not json" });
      assert.equal(bad.status, 400);
    }
    // Only the value itself is reported as carried.
    assert.equal((await version(A)).origin, 1);
    for (const value of [undefined, "", secret(), `${A}x`, A.slice(1), `${A}, ${A}`]) assert.equal((await version(value)).origin, 0, `${value?.length} characters`);
  });
  // With two, it says which: the script waits for the new value, the second, before it drops the old.
  await serve({ originSecrets: [A, B], originReport: true }, async ({ version }) => {
    assert.equal((await version(A)).origin, 1);
    assert.equal((await version(B)).origin, 2);
    for (const value of [undefined, `${A},${B}`, `${A}, ${B}`, secret()]) assert.equal((await version(value)).origin, 0);
  });
});

test("/api/version names the run of the server: the same all through one, different in another, and in its refusals", async () => {
  let first;
  await serve({ originSecrets: [A] }, async ({ ask, version }) => {
    first = (await version(A)).process;
    assert.match(first, PROCESS_ID);
    for (let i = 0; i < 3; i++) assert.equal((await version(A)).process, first);
    // A refusal names the same process, so the script can tell which run refused it.
    assert.equal((await ask("GET", "/api/version")).headers[PROCESS_HEADER.toLowerCase()], first);
  });
  for (const options of [{ originSecrets: [A] }, {}, { originSecrets: [A], originReport: true }]) {
    await serve(options, async ({ version }) => {
      const other = (await version(A)).process;
      assert.match(other, PROCESS_ID);
      assert.notEqual(other, first);
    });
  }
});

test("a refused request is never counted by the throttle, whatever CF-Connecting-IP it names", () =>
  serve({ originSecrets: [A] }, async ({ post }) => {
    assert.equal((await post("/api/register", { name: "Ann", password: "correct horse", familyCode: "pancakes", ...BOXES }, { auth: A })).status, 201);
    // Many more wrong passwords than the throttle allows, each naming Bob, none with the secret.
    for (let i = 0; i < 25; i++) {
      assert.equal((await post("/api/login", { name: `nobody-${i}`, password: "wrong" }, { visitor: BOB, auth: i % 2 ? secret() : undefined })).status, 403);
    }
    // Bob through the zone is not shut out: none of those were counted against him.
    for (let i = 0; i < 10; i++) {
      assert.equal((await post("/api/login", { name: `nobody-${i}`, password: "wrong" }, { visitor: BOB, auth: A })).status, 401, `try ${i + 1}`);
    }
    // His own ten are, and the eleventh is refused; Ann on the same edge server is not held up,
    // so the address counted was the one the zone named.
    assert.equal((await post("/api/login", { name: "nobody-10", password: "wrong" }, { visitor: BOB, auth: A })).status, 429);
    assert.equal((await post("/api/login", { name: "Ann", password: "correct horse" }, { visitor: ANN, auth: A })).status, 200);
  }));

test("in report mode a request without the value is counted by the address it came from, not the one it names", () =>
  serve({ originSecrets: [A], originReport: true }, async ({ post }) => {
    assert.equal((await post("/api/register", { name: "Ann", password: "correct horse", familyCode: "pancakes", ...BOXES }, { auth: A })).status, 201);
    // Ten wrong passwords naming Bob, without the value: served, and counted against the edge server.
    for (let i = 0; i < 10; i++) {
      assert.equal((await post("/api/login", { name: `nobody-${i}`, password: "wrong" }, { visitor: BOB })).status, 401, `try ${i + 1}`);
    }
    // So the next request from that edge server without the value is held up, whoever it names...
    assert.equal((await post("/api/login", { name: "Ann", password: "correct horse" }, { visitor: ANN })).status, 429);
    // ...and Bob and Ann with it are counted as themselves, untouched by those ten.
    assert.equal((await post("/api/login", { name: "nobody-0", password: "wrong" }, { visitor: BOB, auth: A })).status, 401);
    assert.equal((await post("/api/login", { name: "Ann", password: "correct horse" }, { visitor: ANN, auth: A })).status, 200);
  }));

test("CF-Connecting-IP is believed only on a request the origin check let through on its own merits", () => {
  const request = (headers) => ({ ip: EDGE, headers, get: (name) => headers[name.toLowerCase()] });
  const run = (check, req) => {
    let status = null;
    const res = { status(s) { status = s; return this; }, set() { return this; }, end() {} };
    let through = false;
    check(req, res, () => (through = true));
    return { through, status };
  };
  // A request that never met the check (a route mounted before it) is counted by the edge server's address.
  const unchecked = request({ "cf-connecting-ip": ANN });
  assert.equal(passedOriginCheck(unchecked), false);
  assert.deepEqual(clientAddress(unchecked), { key: EDGE, via: "direct", wide: null });
  // Through the check with the secret: the zone's word for the visitor is taken.
  const zone = request({ "cf-connecting-ip": ANN, "x-origin-auth": A });
  assert.deepEqual(run(makeOriginCheck([A]), zone), { through: true, status: null });
  assert.deepEqual(clientAddress(zone), { key: ANN, via: "cloudflare", wide: null });
  // Refused by the check: never marked, so even a handler that ran anyway would not believe it.
  const forged = request({ "cf-connecting-ip": BOB, "x-origin-auth": secret() });
  assert.deepEqual(run(makeOriginCheck([A]), forged), { through: false, status: 403 });
  assert.deepEqual(clientAddress(forged), { key: EDGE, via: "direct", wide: null });
  // With no secret every request is let through, and believed as before #367.
  const before = request({ "cf-connecting-ip": BOB });
  assert.deepEqual(run(makeOriginCheck([]), before), { through: true, status: null });
  assert.deepEqual(clientAddress(before), { key: BOB, via: "cloudflare", wide: null });
  // Report mode: everything goes on, but only a request with a value is believed.
  const report = makeOriginCheck([A, B], { report: true });
  const without = request({ "cf-connecting-ip": BOB });
  assert.deepEqual(run(report, without), { through: true, status: null });
  assert.equal(passedOriginCheck(without), false);
  assert.equal(originValueCarried(without), 0);
  assert.deepEqual(clientAddress(without), { key: EDGE, via: "direct", wide: null });
  for (const [value, carried] of [[A, 1], [B, 2]]) {
    const carrying = request({ "cf-connecting-ip": ANN, "x-origin-auth": value });
    assert.deepEqual(run(report, carrying), { through: true, status: null });
    assert.equal(originValueCarried(carrying), carried);
    assert.deepEqual(clientAddress(carrying), { key: ANN, via: "cloudflare", wide: null });
  }
});

test("the secret is in no log line, from start to an error", async () => {
  const lines = [];
  const saved = {};
  const kinds = ["log", "info", "warn", "error", "debug", "trace"];
  for (const k of kinds) {
    saved[k] = console[k];
    console[k] = (...args) => lines.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  }
  try {
    // What index.js says at start, in both modes, and what it says when the setting cannot be a secret.
    for (const ORIGIN_CHECK of ["", "report"]) lines.push(originSaid(originFromEnv({ ORIGIN_SECRET: `${A},${B}`, ORIGIN_CHECK })));
    for (const value of [A.slice(0, MIN_SECRET_LENGTH - 1), `${A},${B.slice(0, MIN_SECRET_LENGTH - 1)}`]) {
      assert.throws(() => originFromEnv({ ORIGIN_SECRET: value }), (err) => lines.push(err.message) > 0);
    }
    assert.throws(() => originFromEnv({ ORIGIN_SECRET: A, ORIGIN_CHECK: "nope" }), (err) => lines.push(err.message) > 0);
    // A lookup that fails unexpectedly, so the error handler prints the whole error.
    const lookupBarcode = async () => {
      throw new Error("the food database fell over");
    };
    const app = createApp({
      db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
      familyCode: "pancakes", secureCookies: true, originSecrets: [A, B], signupsPerDay: 1000, signupsPerVisitor: 1000,
      limits: { outsidePerMinute: 1e6, outsidePerDay: 1e6, outsideVisitorPerMinute: 1e6, outsideAllPerMinute: 1e6 },
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const send = (method, url, { auth = A, body, cookie } = {}) =>
        fetch(base + url, {
          method,
          headers: {
            "X-Forwarded-For": EDGE, "CF-Connecting-IP": ANN, [ORIGIN_HEADER]: auth,
            ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      const made = await send("POST", "/api/register", { body: { name: "Ann", password: "correct horse", familyCode: "pancakes", ...BOXES } });
      assert.equal(made.status, 201);
      const cookie = made.headers.get("set-cookie").split(";")[0];
      assert.equal((await send("POST", "/api/login", { auth: B, body: { name: "Ann", password: "wrong" } })).status, 401);
      assert.equal((await send("POST", "/api/login", { auth: `${A}x`, body: { name: "Ann", password: "wrong" } })).status, 403);
      assert.equal((await send("GET", `/api/foods/barcode/${VALID_UPC}`, { cookie })).status, 500);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    for (const k of kinds) console[k] = saved[k];
  }
  assert.ok(lines.some((l) => l.includes("the food database fell over")), "the error was printed");
  assert.ok(lines.some((l) => l.startsWith("Sign-in throttle:")), "the throttle said how it counted");
  assert.ok(lines.some((l) => l.includes("ORIGIN_CHECK=report: no request is refused")), "the report-mode line was said");
  for (const line of lines) {
    assert.ok(!line.includes(A) && !line.includes(B), `a log line holds the secret: ${line.slice(0, 80)}`);
    assert.ok(!line.includes(A.slice(0, 20)) && !line.includes(B.slice(0, 20)), "nor a part of it");
  }
});
