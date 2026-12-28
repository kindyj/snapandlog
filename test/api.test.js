import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, test } from "node:test";
import { AnalyzeError, fakeAnalyzer, fakeAnalyzerFor, fakeFoodLookup, fakeLabelReader, fakeServingGuesser } from "../server/analyze.js";
import { MAX_IMAGE_BASE64 } from "../server/app-helpers.js";
import { HEALTH_CONSENT, createApp, frontEndFromDiskOn } from "../server/app.js";
import { openDb, photoTag, setAdmins } from "../server/db.js";
import { Sink } from "../server/export.js";
import { ageOn, dayNumber, planForDay, weightOn, weightReport } from "../server/plan.js";
import { listenOn } from "./serve.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

let server;
let base;
let db;
// What the server would say about its database backups; null while they are healthy.
let backupWarning = null;

// The outside food databases, stubbed: what they know by 14-digit GTIN, and every code asked.
const outside = new Map();
const outsideAsked = [];
async function lookupBarcode(gtin) {
  outsideAsked.push(gtin);
  return outside.get(gtin) ?? null;
}

before(async () => {
  db = openDb(":memory:");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader, guessServing: fakeServingGuesser,
    familyCode: "pancakes", dailyAiLimit: 2, signupsPerDay: 1000, signupsPerVisitor: 1000,
    // Every test here is one visitor, so the limits on outside lookups (tested in outside-lookups.test.js) and on
    // password hashes (tested in auth.test.js) are lifted.
    limits: { outsidePerMinute: 1e6, outsidePerDay: 1e6, outsideVisitorPerMinute: 1e6, outsideAllPerMinute: 1e6, hashVisitorPer15Min: 1e6 },
    backupWarning: () => backupWarning,
    // The models an admin's meal is also estimated on. The second one always fails.
    compareAnalyzers: [
      { model: "claude-sonnet-5-5", analyze: fakeAnalyzerFor("claude-sonnet-5-5", 0.9) },
      {
        model: "claude-haiku-5-5",
        analyze: async () => {
          throw new AnalyzeError(502, "The AI had a problem. Try again.");
        },
      },
    ],
  });
  server = await listenOn(app);
  // The server and the tests' fetch share this process's one event loop. A test that holds it past
  // the server's idle limit (6 s on Node 22.23: keepAliveTimeout plus keepAliveTimeoutBuffer), as
  // the export test's VACUUM INTO of this database can on a busy machine, sent its next request on
  // a kept-alive connection that the server's overdue timer then closed: ECONNRESET, "fetch
  // failed". With no idle limit here, only the client, which knows when it last used a connection,
  // lets one go.
  server.keepAliveTimeout = 0;
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A tiny client that remembers its session cookie, like one person's phone. `root` is another server's address. */
function client(root) {
  let cookie = "";
  return async (method, url, body) => {
    const res = await fetch((root ?? base) + url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c)); // the marker has its own line; only the session cookie's is followed (#241)
    if (set) cookie = set.split(";")[0];
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, body: isJson ? await res.json() : await res.arrayBuffer() };
  };
}

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const meal = (over = {}) => ({
  day: "2026-11-29",
  title: "Lunch",
  source: "photo",
  items: [{ name: "Rice", portion: "1 cup", calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 }],
  ...over,
});

const hal = client();
const rae = client();

test("the page is never cached and asks for its script and styles by version", async () => {
  const res = await fetch(base + "/");
  const html = await res.text();
  assert.equal(res.headers.get("cache-control"), "no-store");
  const script = html.match(/src="(app\.js\?v=[A-Za-z0-9_-]{16})"/)?.[1];
  const styles = html.match(/href="(style\.css\?v=[A-Za-z0-9_-]{16})"/)?.[1];
  assert.ok(script && styles, "both files carry a version");
  assert.equal((await fetch(`${base}/${script}`)).status, 200);
  assert.equal((await fetch(`${base}/${styles}`)).status, 200);
  assert.doesNotMatch(html, /__[A-Z_]+__/, "every placeholder was filled");
});

const IMMUTABLE = "public, max-age=31536000, immutable";
const tagOf = (file) => photoTag(fs.readFileSync(new URL(`../public/${file}`, import.meta.url)));

test("the page's versions are the files' own tags, and only the matching address is kept for a year", async () => {
  const html = await (await fetch(base + "/")).text();
  const meta = (name) => html.match(new RegExp(`<meta name="${name}" content="([A-Za-z0-9_-]+)"`))?.[1];
  assert.equal(html.match(/src="app\.js\?v=([^"]+)"/)[1], tagOf("app.js"));
  assert.equal(html.match(/href="style\.css\?v=([^"]+)"/)[1], tagOf("style.css"));
  assert.equal(meta("vendor-barcode-v"), tagOf("vendor/barcode-detector.js"));
  assert.equal(meta("vendor-wasm-v"), tagOf("vendor/zxing_reader.wasm"));
  assert.ok(meta("front-end-version"), "the page says which front end it is");
  for (const file of ["app.js", "style.css", "vendor/barcode-detector.js", "vendor/zxing_reader.wasm"]) {
    const bytes = fs.readFileSync(new URL(`../public/${file}`, import.meta.url));
    const good = await fetch(`${base}/${file}?v=${tagOf(file)}`);
    assert.equal(good.status, 200, file);
    assert.equal(good.headers.get("cache-control"), IMMUTABLE, file);
    assert.equal(good.headers.get("content-security-policy"), DENY_ALL, file);
    assertSecurityHeaders(good, file);
    assert.deepEqual(Buffer.from(await good.arrayBuffer()), bytes, file);
    // No version, a wrong one, an old-looking one, a repeated one and an odd one: the current file, never kept.
    for (const q of ["", "?v=", "?v=nope", `?v=${tagOf(file).slice(1)}`, `?v=${tagOf(file)}&v=x`, `?v[]=${tagOf(file)}`, "?other=1", `?v=${tagOf(file)}x`]) {
      const res = await fetch(`${base}/${file}${q}`);
      assert.equal(res.status, 200, file + q);
      assert.equal(res.headers.get("cache-control"), "no-cache", file + q);
      assert.equal(res.headers.get("content-security-policy"), DENY_ALL, file + q);
      assertSecurityHeaders(res, file + q);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes, file + q);
    }
    // A conditional request still works, so a no-cache answer costs a 304 and not the file.
    const first = await fetch(`${base}/${file}`);
    // (Through node:http: fetch adds its own Cache-Control: no-cache to a conditional request, which forbids a 304.)
    const again = await new Promise((resolve, reject) =>
      http.get(`${base}/${file}`, { headers: { "If-None-Match": first.headers.get("etag") } }, (res) => (res.resume(), resolve(res))).on("error", reject),
    );
    assert.equal(again.statusCode, 304, file);
  }
  const head = await fetch(`${base}/app.js?v=${tagOf("app.js")}`, { method: "HEAD" });
  assert.equal(head.headers.get("cache-control"), IMMUTABLE);
  // Other files in public/ are untouched by this, and the page is still never kept.
  assert.doesNotMatch((await fetch(base + "/icon.svg")).headers.get("cache-control"), /immutable|31536000/);
  assert.equal((await fetch(base + "/")).headers.get("cache-control"), "no-store");
});

test("what is marked immutable is always the bytes its tag names, whatever the disk holds later", async () => {
  // A copy of public/ the test may edit, and a second app serving it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "public-"));
  fs.cpSync(new URL("../public", import.meta.url), dir, { recursive: true });
  const app = createApp({ db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader, publicRoot: dir });
  const srv = await listenOn(app);
  const root = `http://127.0.0.1:${srv.address().port}`;
  try {
    const files = ["app.js", "style.css", "vendor/barcode-detector.js", "vendor/zxing_reader.wasm"];
    const before = new Map(files.map((f) => [f, fs.readFileSync(path.join(dir, f))]));
    const html = await (await fetch(root + "/")).text();
    const tags = new Map(files.map((f) => [f, photoTag(before.get(f))]));
    // A deploy lands new files under the running process: every one changes on disk.
    for (const f of files) fs.appendFileSync(path.join(dir, f), f.endsWith(".js") ? "\n// changed\n" : f.endsWith(".css") ? "\n/* changed */\n" : "\0changed");
    for (const f of files) {
      for (const q of [`?v=${tags.get(f)}`, "", "?v=other"]) {
        for (const method of ["GET", "HEAD"]) {
          const res = await fetch(`${root}/${f}${q}`, { method });
          assert.equal(res.status, 200, `${f}${q}`);
          assert.equal(res.headers.get("etag"), `"${tags.get(f)}"`, `${f}${q}: the tag is the strong ETag`);
          assert.equal(res.headers.get("cache-control"), q === `?v=${tags.get(f)}` ? IMMUTABLE : "no-cache", `${f}${q}`);
          assert.equal(res.headers.get("content-length"), String(before.get(f).length), `${f}${q}`);
          if (method === "GET") assert.deepEqual(Buffer.from(await res.arrayBuffer()), before.get(f), `${f}${q}: the bytes at start, not the disk's`);
        }
      }
      // A range is not answered in part: the whole file, 200, and no 206 marked immutable.
      const ranged = await fetch(`${root}/${f}?v=${tags.get(f)}`, { headers: { Range: "bytes=0-9" } });
      assert.equal(ranged.status, 200, f);
      assert.equal((await ranged.arrayBuffer()).byteLength, before.get(f).length, f);
    }
    assert.equal((await fetch(`${root}/vendor/zxing_reader.wasm`)).headers.get("content-type"), "application/wasm");
    // The page still names the tags it started with.
    assert.equal(html.match(/src="app\.js\?v=([^"]+)"/)[1], tags.get("app.js"));
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("another spelling of a versioned file's address goes to the plain one and is never kept by default headers", async () => {
  const tag = tagOf("app.js");
  for (const [spelling, target] of [
    ["/app%2ejs", "/app.js"], ["/%61pp.js?v=" + tag, `/app.js?v=${tag}`], ["//app.js", "/app.js"],
    ["/vendor//barcode-detector.js", "/vendor/barcode-detector.js"], ["/vendor%2Fzxing_reader.wasm", "/vendor/zxing_reader.wasm"],
  ]) {
    const res = await fetch(base + spelling, { redirect: "manual" });
    assert.equal(res.status, 308, spelling);
    assert.equal(res.headers.get("location"), target, spelling);
    const followed = await fetch(base + spelling);
    assert.equal(followed.status, 200, spelling);
    assert.ok(["no-cache", IMMUTABLE].includes(followed.headers.get("cache-control")), spelling);
  }
});

test("dot segments in a versioned file's address go to the plain one, and a redirect never leaves the site", async () => {
  const to = { hostname: "127.0.0.1", port: server.address().port };
  // The path exactly as given: fetch tidies . and .. segments before sending.
  const get = (rawPath) => new Promise((resolve, reject) => http.get({ ...to, path: rawPath }, (res) => (res.resume(), resolve(res))).on("error", reject));
  const tag = tagOf("app.js");
  for (const [spelling, target] of [
    ["/./app.js", "/app.js"], ["/vendor/%2e%2e/app.js", "/app.js"], ["/vendor/../app.js", "/app.js"], ["/%2e/app.js?v=" + tag, `/app.js?v=${tag}`],
    ["/vendor/./zxing_reader.wasm", "/vendor/zxing_reader.wasm"], ["/vendor/x/%2E%2E/barcode-detector.js", "/vendor/barcode-detector.js"],
    ["/..%2fapp.js", "/app.js"], ["/%2f/evil.example/../app.js", "/app.js"], ["//evil.example/../app.js", "/app.js"],
  ]) {
    const res = await get(spelling);
    assert.equal(res.statusCode, 308, spelling);
    assert.equal(res.headers.location, target, spelling);
    assert.match(res.headers.location, /^\/[^/\\]/, `${spelling}: a path on this site, never //host`);
  }
  // Something that is not one of the four is not redirected by this rule (and `..` cannot climb out of public/).
  assert.notEqual((await get("/vendor/../icon.svg")).statusCode, 308);
});

test("the development switch is on only under npm run dev, on a site that is not https", () => {
  assert.equal(frontEndFromDiskOn({ npm_lifecycle_event: "dev" }, false), true);
  assert.equal(frontEndFromDiskOn({ npm_lifecycle_event: "dev" }, true), false, "never on a real site");
  for (const event of ["start", "test", undefined, "", "DEV", "predev"]) assert.equal(frontEndFromDiskOn({ npm_lifecycle_event: event }, false), false, String(event));
  assert.equal(frontEndFromDiskOn({}, false), false);
});

test("with the development switch on, nothing is immutable and the version header follows the files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "public-dev-"));
  fs.cpSync(new URL("../public", import.meta.url), dir, { recursive: true });
  const app = createApp({ db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader, publicRoot: dir, frontEndFromDisk: true });
  const srv = await listenOn(app);
  const root = `http://127.0.0.1:${srv.address().port}`;
  const loadedBy = async () => (await (await fetch(root + "/")).text()).match(/<meta name="front-end-version" content="([^"]+)"/)[1];
  try {
    const first = await loadedBy();
    assert.equal((await fetch(root + "/api/config")).headers.get("x-front-end-version"), first);
    const tag = photoTag(fs.readFileSync(path.join(dir, "app.js")));
    const res = await fetch(`${root}/app.js?v=${tag}`);
    assert.equal(res.headers.get("cache-control"), "no-cache", "the matching address is not kept either");
    // An edit shows on the next request, and the header agrees with the page, so no false notice.
    fs.appendFileSync(path.join(dir, "app.js"), "\n// edited\n");
    const edited = await loadedBy();
    assert.notEqual(edited, first);
    assert.equal((await fetch(root + "/api/config")).headers.get("x-front-end-version"), edited);
    assert.match(await (await fetch(root + "/app.js")).text(), /\/\/ edited/);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every API answer, errors included, says which front end the server has, and the page is the same one", async () => {
  const html = await (await fetch(base + "/")).text();
  const loaded = html.match(/<meta name="front-end-version" content="([^"]+)"/)[1];
  for (const [method, url] of [["GET", "/api/config"], ["GET", "/api/me"], ["POST", "/api/login"], ["GET", "/api/nothing-here"]]) {
    const res = await fetch(base + url, { method, ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{" } : {}) });
    assert.equal(res.headers.get("x-front-end-version"), loaded, `${method} ${url} (${res.status})`);
  }
  assert.equal((await fetch(base + "/app.js")).headers.get("x-front-end-version"), null, "files and the page do not carry it");
  // The page compares it with the one it was loaded as, and says so without reloading by itself.
  const src = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(src, /X-Front-End-Version/);
  assert.match(src, /A new version is available\./);
});

const DENY_ALL = "default-src 'none'; frame-ancestors 'none'";
/** The headers every response carries, whatever it is. */
function assertSecurityHeaders(res, what) {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", what);
  assert.equal(res.headers.get("x-frame-options"), "DENY", what);
  assert.equal(res.headers.get("referrer-policy"), "same-origin", what);
  assert.equal(res.headers.get("permissions-policy"), "camera=(self), microphone=(), geolocation=()", what);
  assert.equal(res.headers.get("strict-transport-security"), null, `${what}: no HSTS unless cookies are secure`);
}

test("the page gets the strictest policy it works under, with nothing inline allowed", async () => {
  for (const path of ["/", "/index.html"]) {
    const res = await fetch(base + path);
    assertSecurityHeaders(res, path);
    const csp = res.headers.get("content-security-policy");
    // The one other host is Cloudflare's analytics script, which Cloudflare adds to the page in
    // transit. The host alone: a source ending in /beacon.min.js would not match the script's
    // address, /beacon.min.js/v<version>. Its reports go to this site, so connect-src stays 'self'.
    assert.equal(
      csp,
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; " +
        "style-src 'self'; img-src 'self' data: blob:; " +
        "connect-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      `${path}: with Google sign-in off, form-action is this site alone`,
    );
    assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|\*/, path);
  }
});

test("which spellings of the page's and a static page's address get the page, and which get the bare file or nothing", async () => {
  const to = { hostname: "127.0.0.1", port: server.address().port };
  // The path exactly as given: fetch tidies . segments before sending.
  const get = (rawPath) =>
    new Promise((resolve, reject) =>
      http.get({ ...to, path: rawPath }, async (res) => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      }).on("error", reject));
  const onDisk = (name) => fs.readFileSync(new URL(`../public/${name}`, import.meta.url));
  const page = await get("/");
  assert.ok(!page.body.equals(onDisk("index.html")), "the page is made from the file, not the file itself");
  for (const spelling of ["/index.html", "/INDEX.HTML", "/index.html/", "//"]) {
    const res = await get(spelling);
    assert.equal(res.status, 200, spelling);
    assert.equal(res.headers["cache-control"], "no-store", spelling);
    assert.equal(res.headers["content-security-policy"], page.headers["content-security-policy"], spelling);
    assert.ok(res.body.equals(page.body), spelling);
  }
  // Not redirected: the file as it is on disk, under the policy that allows nothing.
  for (const [spelling, name] of [
    ["/index%2ehtml", "index.html"], ["//index.html", "index.html"], ["/./index.html", "index.html"],
    ["//privacy.html", "privacy.html"], ["/./privacy.html", "privacy.html"],
  ]) {
    const res = await get(spelling);
    assert.equal(res.status, 200, spelling);
    assert.equal(res.headers["cache-control"], "public, max-age=0", spelling);
    assert.equal(res.headers["content-security-policy"], DENY_ALL, spelling);
    assert.ok(res.body.equals(onDisk(name)), spelling);
  }
  for (const spelling of ["//privacy", "/./privacy"]) assert.equal((await get(spelling)).status, 404, spelling);
});

test("the acknowledgements page has no inline style or script, and every licence it links to is served", async () => {
  const page = await fetch(base + "/licenses.html");
  assertSecurityHeaders(page, "/licenses.html");
  // Only what the page uses: its stylesheet and icon. No script, WebAssembly, form target or analytics host.
  assert.equal(
    page.headers.get("content-security-policy"),
    "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'",
  );
  const html = await page.text();
  assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=/i);
  // Any other spelling would load it with a stylesheet that does not resolve, so it is sent to the plain one.
  for (const alt of ["/licenses.html/", "/%6cicenses.html", "/Licenses.html"]) {
    const res = await fetch(base + alt, { redirect: "manual" });
    assert.equal(res.status, 308, alt);
    assert.equal(res.headers.get("location"), "/licenses.html", alt);
  }
  const local = [...html.matchAll(/href="(\/vendor\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(local.length, 5);
  for (const p of local) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers.get("content-type"), /^text\/plain/, p);
  }
  // Licence texts that the vendored files' licences require beside them.
  assert.match(await (await fetch(base + "/vendor/zxing-cpp.LICENSE.txt")).text(), /Apache License[\s\S]*Version 2\.0/);
  assert.match(await (await fetch(base + "/vendor/zxing-wasm.LICENSE.txt")).text(), /MIT License/);
  // GS1's Barcode Syntax Dictionary (Apache-2.0) is credited with its copyright lines and licence text.
  assert.match(html, /GS1 Barcode Syntax Dictionary/);
  const gs1 = await (await fetch(base + "/vendor/gs1-syntax-dictionary.LICENSE.txt")).text();
  assert.match(gs1, /Copyright \(c\) 2021-2026 GS1 AISBL/);
  assert.match(gs1, /Apache License[\s\S]*Version 2\.0[\s\S]*END OF TERMS AND CONDITIONS/);
  // No notice is cut off. Each licence text that opens with the warranty paragraph must reach the
  // sentence that closes it (the MIT texts and the Illinois one end "DEALINGS IN|WITH THE SOFTWARE."),
  // the BSD text its "SUCH DAMAGE.", and the closing rule of the musl block and the headings of the
  // LLVM excerpt are there as the sources have them.
  const third = await (await fetch(base + "/vendor/THIRD-PARTY-NOTICES.txt")).text();
  const warranties = third.match(/THE SOFTWARE IS PROVIDED "AS IS"/g) ?? [];
  const closings = third.match(/OTHER DEALINGS\s+(?:IN|WITH)\s+THE\s+SOFTWARE\./g) ?? [];
  assert.equal(warranties.length, 6, "the notices' MIT and Illinois texts");
  assert.equal(closings.length, warranties.length, "a licence text stops before its last sentence");
  assert.match(third, /SUCH\s+DAMAGE\./, "the BSD text");
  assert.match(third, /OTHER DEALINGS IN THE SOFTWARE\.\r?\n-{70}\r?\n\r?\n   Authors/, "the musl block's closing rule");
  for (const heading of [
    "---- LLVM Exceptions to the Apache 2.0 License ----",
    "Software from third parties included in the LLVM Project:",
    "Legacy LLVM License (https://llvm.org/docs/DeveloperPolicy.html#legacy):",
  ]) {
    assert.ok(third.includes(heading), heading);
  }
  for (const f of ["barcode-detector", "zxing-wasm"]) {
    const t = await (await fetch(base + `/vendor/${f}.LICENSE.txt`)).text();
    assert.match(t, /OTHER DEALINGS IN THE\s+SOFTWARE\.\s*$/, f);
  }
});

test("every other response gets a policy that allows nothing, and a type that cannot be sniffed", async () => {
  const cases = [
    ["/api/me", 401, /^application\/json/],
    ["/app.js", 200, /^text\/javascript/],
    ["/style.css", 200, /^text\/css/],
    ["/vendor/barcode-detector.js", 200, /^text\/javascript/],
    ["/vendor/zxing_reader.wasm", 200, /^application\/wasm$/],
    ["/manifest.webmanifest", 200, /^application\/manifest\+json/],
    ["/icon.svg", 200, /^image\/svg\+xml/],
  ];
  for (const [path, status, type] of cases) {
    const res = await fetch(base + path);
    assert.equal(res.status, status, path);
    // nosniff means a script or stylesheet served under the wrong type is refused, so the types matter.
    assert.match(res.headers.get("content-type"), type, path);
    assert.equal(res.headers.get("content-security-policy"), DENY_ALL, path);
    assertSecurityHeaders(res, path);
  }
  const error = await fetch(`${base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
  assert.equal(error.status, 400);
  assert.equal(error.headers.get("content-security-policy"), DENY_ALL, "an error reply too");
  assertSecurityHeaders(error, "an error reply");
});

test("the real site, and only it, tells browsers to use https for a year", async () => {
  const app = createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    secureCookies: true,
  });
  const secure = await listenOn(app);
  try {
    for (const path of ["/", "/api/me", "/app.js"]) {
      const res = await fetch(`http://127.0.0.1:${secure.address().port}${path}`);
      // Not includeSubDomains and not preload: it binds this one host, and can be let lapse.
      assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000", path);
    }
  } finally {
    secure.close();
  }
});

test("nothing in the page is inline, so its policy needs no 'unsafe-inline'", () => {
  const read = (name) => fs.readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
  const html = read("index.html");
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/i, "no <style>, style attribute or inline handler");
  for (const tag of html.match(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc=/, "every script is a file");

  // h() builds every element. A `style` it is given must go through el.style, which the
  // policy allows, and never be a style attribute, which it blocks: blocked, the calorie
  // bar's width is lost and the bar shows full.
  const source = read("app.js");
  assert.doesNotMatch(source, /setAttribute\(\s*["']style["']|innerHTML|insertAdjacentHTML/);
  const hSource = source.match(/^function h\(tag[\s\S]*?\r?\n}\r?$/m)?.[0];
  assert.ok(hSource, "h() is where it was");
  const fakeDocument = {
    createElement: (tag) => ({
      tag, style: {}, attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      addEventListener() {},
      append() {},
    }),
    createTextNode: (text) => text,
  };
  const h = new Function("document", `${hSource}\nreturn h;`)(fakeDocument);
  const bar = h("div", { style: "width:25%", title: "eaten" });
  assert.equal(bar.style.cssText, "width:25%");
  assert.deepEqual(bar.attrs, { title: "eaten" }, "no style attribute");
});

test("nothing works before signing in", async () => {
  assert.equal((await client()("GET", "/api/me")).status, 401);
  assert.equal((await client()("GET", "/api/days/2026-11-29")).status, 401);
});

test("sign-up needs the invite code and a real password", async () => {
  const wrongCode = await hal("POST", "/api/register", { name: "Hal", password: "longenough", familyCode: "nope", ...BOXES });
  assert.equal(wrongCode.status, 403);
  assert.equal(wrongCode.body.error, "That invite code is not right.");
  assert.equal((await hal("POST", "/api/register", { name: "Hal", password: "short", familyCode: "pancakes", ...BOXES })).status, 400);
  const ok = await hal("POST", "/api/register", { name: "Hal", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.user.calorie_goal, 2000);
  assert.equal((await rae("POST", "/api/register", { name: "hal", password: "longenough", familyCode: "pancakes", ...BOXES })).status, 409);
  assert.equal((await rae("POST", "/api/register", { name: "Rae", password: "longenough", familyCode: "pancakes", ...BOXES })).status, 201);
});

test("sign-in checks the password", async () => {
  const phone = client();
  assert.equal((await phone("POST", "/api/login", { name: "Hal", password: "wrongwrong" })).status, 401);
  assert.equal((await phone("POST", "/api/login", { name: "Hal", password: "longenough" })).status, 200);
  assert.equal((await phone("GET", "/api/me")).body.user.name, "Hal");
  await phone("POST", "/api/logout");
  assert.equal((await phone("GET", "/api/me")).status, 401);
});

test("a photo, a description, or both become an estimate; the daily cap stops a third one", async () => {
  const first = await hal("POST", "/api/analyze", { image: PHOTO, note: "extra butter" });
  assert.equal(first.status, 200);
  assert.equal(first.body.estimate.items.length, 3);
  assert.match(first.body.estimate.notes, /extra butter/);

  assert.equal((await hal("POST", "/api/analyze", { image: "data:text/html;base64,AAAA" })).status, 400);
  const nothing = await hal("POST", "/api/analyze", { image: null, note: "   " });
  assert.equal(nothing.status, 400);
  assert.equal(nothing.body.error, "Add a photo or describe the meal.");

  const textOnly = await hal("POST", "/api/analyze", { image: null, note: "two eggs and toast" });
  assert.equal(textOnly.status, 200, "a description alone is enough");
  assert.match(textOnly.body.estimate.notes, /two eggs and toast/);

  assert.equal((await hal("POST", "/api/analyze", { image: PHOTO })).status, 429);
  assert.equal((await rae("POST", "/api/analyze", { image: PHOTO })).status, 200, "the cap is per person");

  // The fake AI reports 2000 input and 500 output tokens on Sonnet 5.6: $0.009 a call.
  const halUse = (await hal("GET", "/api/usage")).body;
  assert.equal(halUse.estimates, 2, "refused and rejected requests are not counted");
  assert.ok(Math.abs(halUse.cost_usd - 0.018) < 1e-9);
  assert.equal(halUse.recent[0].model, "claude-sonnet-5-6");
  assert.equal((await rae("GET", "/api/usage")).body.estimates, 1, "usage is per person");
});

test("a named food is looked up per 100 g, and lookups share the daily cap with estimates", async () => {
  assert.equal((await client()("POST", "/api/foods/lookup", { food: "peanut butter" })).status, 401);

  const ada = client();
  await ada("POST", "/api/register", { name: "Ada", password: "longenough", familyCode: "pancakes", ...BOXES });
  const blank = await ada("POST", "/api/foods/lookup", { food: "  " });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.error, "food: Name a food.");

  const found = await ada("POST", "/api/foods/lookup", { food: "peanut butter" });
  assert.equal(found.status, 200);
  assert.equal(found.body.food.name, "peanut butter");
  assert.equal(found.body.food.kcal_per_100g, 588);
  assert.equal(found.body.food.unit_g, 16);

  assert.equal((await ada("POST", "/api/analyze", { note: "two eggs" })).status, 200);
  const capped = await ada("POST", "/api/foods/lookup", { food: "rice" });
  assert.equal(capped.status, 429, "a lookup and an estimate used both of the day's calls");
  assert.match(capped.body.error, /from the label/);
  assert.equal((await ada("GET", "/api/usage")).body.estimates, 2, "lookups show in the month's usage");
});

test("with FAKE_AI a lookup naming 'with' gives two foods and 'three' gives three, and the old fields are the blend", async () => {
  const bea = client();
  await bea("POST", "/api/register", { name: "Bea", password: "longenough", familyCode: "pancakes", ...BOXES });
  const two = (await bea("POST", "/api/foods/lookup", { food: "ice cream with fudge" })).body.food;
  assert.deepEqual(two.foods.map((x) => x.name), ["Vanilla ice cream", "Chocolate hazelnut spread"]);
  assert.ok(Math.abs(two.foods.reduce((sum, x) => sum + x.share, 0) - 1) < 1e-12);
  assert.equal(two.name, two.title);
  assert.equal(two.kcal_per_100g, Math.round((0.8 * 207 + 0.2 * 539) * 100) / 100);
  const three = (await bea("POST", "/api/foods/lookup", { food: "the three of them" })).body.food;
  assert.equal(three.foods.length, 3);
});

test("meals are saved, listed by day, edited and deleted", async () => {
  const created = await hal("POST", "/api/meals", meal({ thumb: PHOTO }));
  assert.equal(created.status, 201);
  const id = created.body.id;

  let day = (await hal("GET", "/api/days/2026-11-29")).body;
  assert.equal(day.meals.length, 1);
  assert.equal(day.meals[0].has_thumb, true);
  assert.deepEqual(day.meals[0].items[0], { ...meal().items[0], grams: null }, "a food saved without a weight has none");
  assert.equal((await hal("GET", "/api/days/2026-11-28")).body.meals.length, 0);

  const thumb = await hal("GET", `/api/meals/${id}/thumb`);
  assert.equal(thumb.status, 200);
  assert.equal(Buffer.from(thumb.body).toString("base64"), "/9j/4AAQSkZJRg==");

  const twoItems = [...meal().items, { name: "Beans", portion: "", calories: 120, protein_g: 8, carbs_g: 20, fat_g: 1 }];
  assert.equal((await hal("PUT", `/api/meals/${id}`, meal({ title: "Big lunch", items: twoItems }))).status, 200);
  day = (await hal("GET", "/api/days/2026-11-29")).body;
  assert.equal(day.meals[0].title, "Big lunch");
  assert.equal(day.meals[0].items.length, 2);
  assert.equal(day.meals[0].has_thumb, true, "editing without a thumb keeps the photo");

  assert.equal((await hal("POST", "/api/meals", meal({ items: [] }))).status, 400);
  assert.equal((await hal("POST", "/api/meals", meal({ day: "tomorrow" }))).status, 400);

  assert.equal((await hal("DELETE", `/api/meals/${id}`)).status, 200);
  assert.equal((await hal("GET", "/api/days/2026-11-29")).body.meals.length, 0);
});

test("one person cannot see or change another person's meals", async () => {
  const id = (await hal("POST", "/api/meals", meal({ thumb: PHOTO }))).body.id;
  assert.equal((await rae("GET", "/api/days/2026-11-29")).body.meals.length, 0);
  assert.equal((await rae("PUT", `/api/meals/${id}`, meal())).status, 404);
  assert.equal((await rae("DELETE", `/api/meals/${id}`)).status, 404);
  assert.equal((await rae("GET", `/api/meals/${id}/thumb`)).status, 404);
  assert.equal((await hal("GET", "/api/days/2026-11-29")).body.meals.length, 1);
});

// A whole 1x1 JPEG that decodes (checked with Windows' own decoder on 2026-12-01), not just its first bytes.
const REAL_JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////" +
  "////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
const dataUrl = (type, bytes) => `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`;
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];
const HTML_AS_JPEG = dataUrl("jpeg", "<html><script>alert(1)</script></html>");

/** Signs a new person up, and returns a fetch that sends their session, for reading a reply's headers. */
async function signedUp(name) {
  const res = await fetch(`${base}/api/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
  });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  return (method, url, body) =>
    fetch(base + url, {
      method,
      headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
}

test("a meal's photo must really be a JPEG, and comes back as nothing but an image", async () => {
  const ivy = await signedUp("Ivy");
  const day = "2026-11-20";
  for (const thumb of [HTML_AS_JPEG, "data:image/jpeg;base64,=", dataUrl("jpeg", PNG_BYTES), dataUrl("jpeg", [0xff, 0xd8])]) {
    const refused = await ivy("POST", "/api/meals", meal({ day, thumb }));
    assert.equal(refused.status, 400, thumb.slice(0, 40));
    assert.equal((await refused.json()).error, "thumb: That is not a JPEG photo.");
  }
  assert.equal((await (await ivy("GET", `/api/days/${day}`)).json()).meals.length, 0, "a refused meal is not saved");

  const saved = await ivy("POST", "/api/meals", meal({ day, thumb: REAL_JPEG }));
  assert.equal(saved.status, 201);
  const { id } = await saved.json();
  const thumbBase64 = async () => Buffer.from(await (await ivy("GET", `/api/meals/${id}/thumb`)).arrayBuffer()).toString("base64");
  assert.equal(`data:image/jpeg;base64,${await thumbBase64()}`, REAL_JPEG, "served back byte for byte");

  const served = await ivy("GET", `/api/meals/${id}/thumb`);
  assert.equal(served.headers.get("content-type"), "image/jpeg");
  assert.equal(served.headers.get("content-security-policy"), DENY_ALL);
  assertSecurityHeaders(served, "a thumbnail");

  // An edit is held to the same rule, and a refused one leaves the photo as it was.
  const edit = await ivy("PUT", `/api/meals/${id}`, meal({ day, thumb: HTML_AS_JPEG }));
  assert.equal(edit.status, 400);
  assert.equal((await edit.json()).error, "thumb: That is not a JPEG photo.");
  assert.equal(`data:image/jpeg;base64,${await thumbBase64()}`, REAL_JPEG);
  assert.equal((await ivy("PUT", `/api/meals/${id}`, meal({ day, thumb: PHOTO }))).status, 200);
  assert.equal(`data:image/jpeg;base64,${await thumbBase64()}`, PHOTO, "a JPEG edit is saved");
});

test("a past meal can be logged again: recent meals come newest first, with weights and the photo", async () => {
  const eve = client();
  await eve("POST", "/api/register", { name: "Eve", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.deepEqual((await eve("GET", "/api/meals/recent")).body.meals, []);
  assert.equal((await client()("GET", "/api/meals/recent")).status, 401);

  const bowl = [
    { name: "Chicken", portion: "200 g", grams: 200, calories: 330, protein_g: 62, carbs_g: 0, fat_g: 7 },
    { name: "Cheese", portion: "35 g", grams: 35, calories: 105, protein_g: 8, carbs_g: 1, fat_g: 7 },
  ];
  const first = (await eve("POST", "/api/meals", meal({ day: "2026-11-28", title: "Bowl", items: bowl, thumb: PHOTO }))).body.id;
  await eve("POST", "/api/meals", meal({ day: "2026-11-29", title: "Rice" }));
  await eve("POST", "/api/meals", meal({ day: "2026-11-27", title: "Older" }));

  const recent = (await eve("GET", "/api/meals/recent")).body.meals;
  assert.deepEqual(recent.map((m) => m.title), ["Rice", "Bowl", "Older"], "by day, newest first");
  assert.deepEqual(recent[1].items, bowl, "the weights come back");
  assert.equal((await eve("POST", "/api/meals", meal({ items: [{ ...bowl[0], grams: 0 }] }))).status, 400);

  // Logged again on another day at a new weight, with the first one's photo.
  const again = await eve("POST", "/api/meals", meal({ day: "2026-11-30", title: "Bowl", source: "manual", items: bowl, thumb_from: first }));
  assert.equal(again.status, 201);
  const day = (await eve("GET", "/api/days/2026-11-30")).body;
  assert.equal(day.meals[0].has_thumb, true);
  const thumb = await eve("GET", `/api/meals/${again.body.id}/thumb`);
  assert.equal(Buffer.from(thumb.body).toString("base64"), "/9j/4AAQSkZJRg==");
  await eve("DELETE", `/api/meals/${first}`);
  assert.equal((await eve("GET", `/api/meals/${again.body.id}/thumb`)).status, 200, "the copy is its own photo");

  // Nobody else's meals are listed, and nobody else's photo can be copied.
  assert.ok((await rae("GET", "/api/meals/recent")).body.meals.every((m) => m.title !== "Bowl"));
  const stolen = await rae("POST", "/api/meals", meal({ thumb_from: again.body.id }));
  assert.equal(stolen.status, 404);
  assert.equal((await rae("GET", "/api/days/2026-11-29")).body.meals.length, 0, "and the refused meal is not saved");
});

test("the calorie goal is per person", async () => {
  assert.equal((await hal("PUT", "/api/me", { calorie_goal: 100 })).status, 400);
  assert.equal((await hal("PUT", "/api/me", { calorie_goal: 2400 })).status, 200);
  assert.equal((await hal("GET", "/api/days/2026-11-29")).body.calorie_goal, 2400);
  assert.equal((await rae("GET", "/api/days/2026-11-29")).body.calorie_goal, 2000);
});

test("weights are one per day, newest first, per person", async () => {
  await hal("PUT", "/api/weights/2026-11-28", { weight_lb: 201.4 });
  await hal("PUT", "/api/weights/2026-11-29", { weight_lb: 200.8 });
  await hal("PUT", "/api/weights/2026-11-29", { weight_lb: 200.2 });
  assert.deepEqual((await hal("GET", "/api/weights")).body.weights, [
    { day: "2026-11-29", weight_lb: 200.2, avg_lb: 200.8, goal_lb: null },
    { day: "2026-11-28", weight_lb: 201.4, avg_lb: 201.4, goal_lb: null },
  ]);
  assert.equal((await rae("GET", "/api/weights")).body.weights.length, 0);
  assert.equal((await hal("PUT", "/api/weights/2026-11-29", { weight_lb: 3 })).status, 400);
  await hal("DELETE", "/api/weights/2026-11-28");
  assert.equal((await hal("GET", "/api/weights")).body.weights.length, 1);
});

// A worked example for a made-up person: 236.4 lb, 66 in, age 47, moderately active, losing 1%
// a week from 2026-09-27. The expected values in the plan tests below are the code's own output
// (server/plan.js) for these made-up figures, pinned so that a change to the arithmetic is noticed.
// The logic was first checked against the spreadsheet it was ported from in 2026-12, with figures
// that are not kept here.
const sam = client();
const samPlan = (over = {}) => ({
  sex: "male", birth_year: 1979, height_in: 66, activity: 1.55, pace_pct: 1,
  goal_weight_lb: null, start_day: "2026-09-27", ...over,
});

test("a plan works the calorie goal out from weight, and falls back until a weight is logged", async () => {
  await sam("POST", "/api/register", { name: "Sam", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal((await sam("PUT", "/api/plan", samPlan({ birth_year: 2015 }))).status, 400, "adults only");
  assert.equal((await sam("PUT", "/api/plan", samPlan({ pace_pct: 3 }))).status, 400);

  const saved = await sam("PUT", "/api/plan", samPlan());
  assert.equal(saved.status, 200);
  assert.equal(saved.body.user.plan_start_day, "2026-09-27");
  assert.equal((await sam("GET", "/api/me")).body.user.height_in, 66);

  let day = (await sam("GET", "/api/days/2026-09-27")).body;
  assert.equal(day.plan, null, "no weight logged yet");
  assert.equal(day.calorie_goal, 2000);

  await sam("PUT", "/api/weights/2026-09-27", { weight_lb: 236.4 });
  day = (await sam("GET", "/api/days/2026-09-27")).body;
  assert.equal(day.calorie_goal, 1700);
  assert.equal(day.plan.deficit, 1182);
  assert.ok(Math.abs(day.plan.tdee - 2926) < 10, `tdee ${day.plan.tdee}`);
  assert.equal(day.plan.goal_weight_lb, 236.4);
  assert.equal(day.plan.floored, false);

  assert.equal((await rae("GET", "/api/days/2026-09-27")).body.calorie_goal, 2000, "plans are per person");
});

test("days without a weigh-in keep the goal steady, and the goal weight keeps dropping", async () => {
  const week = (await sam("GET", "/api/days/2026-10-04")).body;
  assert.equal(week.calorie_goal, 1700, "the weigh-in is 7 days old");
  assert.equal(week.plan.weight_lb, 236.4);
  assert.equal(week.plan.goal_weight_lb, 234, "a week at 1%");
  assert.equal((await sam("GET", "/api/days/2026-10-20")).body.calorie_goal, 1700);
  assert.equal((await sam("GET", "/api/days/2026-09-20")).body.plan.goal_weight_lb, null, "before the plan starts");
});

test("the weight log carries a 7-day average, the goal weight and a summary for today", async () => {
  await sam("PUT", "/api/weights/2026-09-28", { weight_lb: 235.2 });
  await sam("PUT", "/api/weights/2026-09-29", { weight_lb: 234.6 });
  const log = (await sam("GET", "/api/weights?today=2026-09-29")).body;
  assert.deepEqual(log.weights[0], { day: "2026-09-29", weight_lb: 234.6, avg_lb: 235.4, goal_lb: 235.7 });
  assert.deepEqual(log.summary, {
    day: "2026-09-29", avg_lb: 235.4, goal_lb: 235.7, start_lb: 236.4, lost_lb: 1, days: 2,
  });
  assert.equal((await sam("GET", "/api/weights?today=soon")).status, 400);
});

test("reaching the goal weight ends the deficit; turning the plan off brings the fixed goal back", async () => {
  await sam("PUT", "/api/plan", samPlan({ goal_weight_lb: 235.8 }));
  const day = (await sam("GET", "/api/days/2026-09-29")).body;
  assert.equal(day.plan.reached_goal, true);
  assert.equal(day.plan.deficit, 0);
  assert.equal(day.calorie_goal, 2900);
  assert.equal(day.plan.goal_weight_lb, 235.8, "the goal line stops at the goal weight");

  const off = await sam("DELETE", "/api/plan");
  assert.equal(off.body.user.plan_start_day, null);
  assert.equal(off.body.user.sex, "male", "the answers are kept");
  assert.equal((await sam("GET", "/api/days/2026-09-29")).body.calorie_goal, 2000);
});

test("the calculated goal uses the female formula and never drops below the floor", async () => {
  const pat = client();
  await pat("POST", "/api/register", { name: "Pat", password: "longenough", familyCode: "pancakes", ...BOXES });
  await pat("PUT", "/api/weights/2026-09-27", { weight_lb: 130 });
  await pat("PUT", "/api/plan", samPlan({ sex: "female", birth_year: 1986, height_in: 62, activity: 1.2 }));
  const day = (await pat("GET", "/api/days/2026-09-27")).body;
  // Resting burn 10*58.97 + 6.25*157.48 - 5*40 - 161 = 1213, times 1.2 = 1455; less 650 is 805.
  assert.ok(Math.abs(day.plan.tdee - 1455) < 3, `tdee ${day.plan.tdee}`);
  assert.equal(day.plan.deficit, 650);
  assert.equal(day.calorie_goal, 1200);
  assert.equal(day.plan.floored, true);
});

// ---------- the birth year ----------

const BIRTH_YEAR = "birth_year: Give the year you were born, from 1900 to 2100.";
const NOT_ADULT = "The calculated goal is for adults (18 and over). Use a fixed goal instead.";
/** Signs a new person up; `stored` is their users row. */
async function born(name) {
  const call = client();
  const { id } = (await call("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES })).body.user;
  return { call, stored: () => db.prepare("SELECT * FROM users WHERE id = ?").get(id) };
}

test("a plan keeps the year of birth, from 1900, and refuses only an age the year rules out", async () => {
  const { call, stored } = await born("Yara");
  for (const birth_year of [undefined, null, "1990", 1990.5, 1899, 2101, 90]) {
    const r = await call("PUT", "/api/plan", samPlan({ birth_year }));
    assert.deepEqual([r.status, r.body.error], [400, BIRTH_YEAR], String(birth_year));
  }
  // The plan starts in 2026: born in 2008 turns 18 that year, 1906 turns 120.
  for (const [birth_year, status] of [[2009, 400], [2008, 200], [1906, 200], [1905, 400], [1900, 400]]) {
    const r = await call("PUT", "/api/plan", samPlan({ birth_year }));
    assert.equal(r.status, status, String(birth_year));
    if (status === 400) assert.equal(r.body.error, NOT_ADULT);
  }
  assert.equal((await call("PUT", "/api/plan", samPlan({ birth_year: 1900, start_day: "2020-12-31" }))).status, 200, "the first year taken");
  const saved = (await call("PUT", "/api/plan", samPlan({ birth_year: 1990 }))).body.user;
  assert.equal(saved.birth_year, 1990);
  assert.equal((await call("GET", "/api/me")).body.user.birth_year, 1990);
  assert.equal(stored().birth_year, 1990);
  assert.equal((await call("GET", "/api/export")).body.account.birth_year, 1990, "in the export");
});

test("a whole birth date from an older app or page keeps its year alone, in the database and in every answer", async () => {
  const { call, stored } = await born("Olda");
  const { birth_year, ...older } = samPlan();
  const saved = await call("PUT", "/api/plan", { ...older, birth_date: "1979-04-15" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.user.birth_year, 1979);
  assert.ok(!("birth_date" in saved.body.user));
  assert.equal(stored().birth_year, 1979);
  const everything = JSON.stringify([
    saved.body, (await call("GET", "/api/me")).body, stored(), (await call("GET", "/api/export")).body,
  ]);
  assert.ok(!everything.includes("04-15"), "the month and day are nowhere");
  // No column of any table holds it.
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes("1979-04-15"), name);
  }
  // A date that is none is refused, and a year beside a date is the one kept.
  const none = await call("PUT", "/api/plan", { ...older, birth_date: "1950-02-29" });
  assert.deepEqual([none.status, none.body.error], [400, BIRTH_YEAR]);
  assert.equal((await call("PUT", "/api/plan", { ...older, birth_date: "1979-04-15", birth_year: 1981 })).body.user.birth_year, 1981);
});

test("the age from a year is at most half a year out, which moves a day's goal by at most one step", () => {
  const person = { sex: "male", birth_year: 1980, height_in: 70, activity: 1.9, pace_pct: 0, goal_weight_lb: null, plan_start_day: "2026-01-01" };
  // What the exact date gave before: the days since it, over 365.25. The furthest is 1 January of a leap
  // year, 183 days from 2 July.
  const exact = (birth, day) => (dayNumber(day) - dayNumber(birth)) / 365.25;
  let furthest = 0;
  for (const birth of ["1980-01-01", "1980-04-15", "1980-07-02", "1980-12-31"]) {
    for (const day of ["2026-01-01", "2026-07-02", "2026-12-31", "2028-02-29"]) {
      furthest = Math.max(furthest, Math.abs(exact(birth, day) - ageOn(1980, day)));
    }
  }
  assert.ok(furthest > 0.5 && furthest < 0.502, `${furthest} years`);
  // 5 kcal a year at rest, times the highest activity, 1.9: under 5 kcal a day.
  assert.ok(furthest * 5 * 1.9 < 4.8, `${furthest * 9.5} kcal`);
  // The goal is rounded to 100. At a weight whose burn falls just either side of a rounding edge, the
  // two ages give goals one step apart, and never more.
  const burn = (lb, age) => (10 * lb * 0.453592 + 6.25 * 70 * 2.54 - 5 * age + 5) * 1.9;
  const goal = (n) => Math.round(n / 100) * 100;
  const day = "2026-07-02";
  const steps = new Set();
  for (let lb = 150; lb < 200; lb += 0.1) {
    const now = planForDay(person, [{ day, weight_lb: lb }], day).calorie_goal;
    assert.equal(now, goal(burn(lb, ageOn(1980, day))));
    for (const birth of ["1980-01-01", "1980-12-31"]) steps.add(Math.abs(now - goal(burn(lb, exact(birth, day)))));
  }
  assert.deepEqual([...steps].sort((a, b) => a - b), [0, 100]);
  // The age goes up steadily, a day at a time, over the turn of a year too.
  assert.ok(Math.abs(ageOn(1980, "2027-01-01") - ageOn(1980, "2026-12-31") - 1 / 365.25) < 1e-9);
});

// The sheet's "Goal Miss Adjustment" (issue #15). Drew starts at 240 lb, so the goal line is
// at 239.7 lb the next day and his deficit is about 1,200.
test("being off the goal-weight line moves the goal, by at most half the deficit", async () => {
  const drew = client();
  await drew("POST", "/api/register", { name: "Drew", password: "longenough", familyCode: "pancakes", ...BOXES });
  await drew("PUT", "/api/weights/2026-09-27", { weight_lb: 240 });
  await drew("PUT", "/api/plan", samPlan());
  const dayWith = async (weight) => {
    await drew("PUT", "/api/weights/2026-09-28", { weight_lb: weight });
    return (await drew("GET", "/api/days/2026-09-28")).body;
  };

  assert.equal((await drew("GET", "/api/days/2026-09-27")).body.plan.adjustment, 0, "on the line");

  // Averages 235 lb, 4.7 lb under the line: 1,164 a day would catch up, capped at half of 1,175.
  let day = await dayWith(230);
  assert.equal(day.plan.deficit, 1175);
  assert.ok(Math.abs(day.plan.adjustment - 587.5) <= 0.5, `adjustment ${day.plan.adjustment}`);
  assert.equal(day.calorie_goal, 2300, "burns 2,916, less 1,175, plus 588");

  // Averages 240.5 lb, 0.8 lb over the line: 0.843 * 3500 / 14 more is cut.
  day = await dayWith(241);
  assert.equal(day.plan.adjustment, -211);
  assert.equal(day.calorie_goal, 1500);

  // Averages 243 lb, 3.3 lb over: the cut is capped at half of 1,215, and the floor still holds.
  day = await dayWith(246);
  assert.ok(Math.abs(day.plan.adjustment + 607.5) <= 0.5, `adjustment ${day.plan.adjustment}`);
  assert.equal(day.calorie_goal, 1500);
  assert.equal(day.plan.floored, true);

  // No weigh-in for a week: the old weight against a line that kept falling says nothing.
  day = (await drew("GET", "/api/days/2026-10-10")).body;
  assert.equal(day.plan.adjustment, 0);
  assert.equal(day.calorie_goal, 1800);
});

// A made-up 38 in waist at 214 lb, losing 1% a week from 2026-08-19, reaches the weight for a
// 36 on 2026-09-26 and for a 34 on 2026-11-05 (the code's own output, as for Sam above).
test("waist sizes get a weight in proportion and the day the goal line reaches it", async () => {
  const lee = client();
  await lee("POST", "/api/register", { name: "Lee", password: "longenough", familyCode: "pancakes", ...BOXES });
  await lee("PUT", "/api/weights/2026-08-19", { weight_lb: 214 });
  assert.equal((await lee("GET", "/api/weights?today=2026-08-19")).body.waist, null, "no waist size given yet");
  assert.equal((await lee("PUT", "/api/waist", { waist_in: 4, weight_lb: 214 })).status, 400);

  const saved = await lee("PUT", "/api/waist", { waist_in: 38, weight_lb: 214 });
  assert.equal(saved.body.user.waist_in, 38);
  let waist = (await lee("GET", "/api/weights?today=2026-08-19")).body.waist;
  assert.deepEqual(waist.sizes[0], { waist_in: 36, weight_lb: 202.7, day: null, reached: false }, "no plan, so no day");

  await lee("PUT", "/api/plan", samPlan({ start_day: "2026-08-19" }));
  waist = (await lee("GET", "/api/weights?today=2026-08-19")).body.waist;
  assert.equal(waist.now_in, 38);
  assert.deepEqual(waist.sizes[0], { waist_in: 36, weight_lb: 202.7, day: "2026-09-26", reached: false });
  assert.deepEqual(waist.sizes[1], { waist_in: 34, weight_lb: 191.5, day: "2026-11-05", reached: false });

  await lee("PUT", "/api/weights/2026-09-30", { weight_lb: 200 });
  waist = (await lee("GET", "/api/weights?today=2026-09-30")).body.waist;
  assert.equal(waist.sizes[0].reached, true, "the 7-day average is under the weight for a 36");
  assert.equal(waist.sizes[1].reached, false);

  await lee("PUT", "/api/plan", samPlan({ start_day: "2026-08-19", goal_weight_lb: 185 }));
  waist = (await lee("GET", "/api/weights?today=2026-09-30")).body.waist;
  assert.deepEqual(waist.sizes.map((s) => s.waist_in), [36, 34], "sizes stop at the goal weight");

  assert.equal((await rae("GET", "/api/weights?today=2026-09-30")).body.waist, null, "waist sizes are per person");
  await lee("DELETE", "/api/waist");
  assert.equal((await lee("GET", "/api/weights?today=2026-09-30")).body.waist, null);
});

// The rule: sizes count up from XXS as equal steps in weight. An XL is 6 steps, so at a made-up
// 222 lb a step is 37 lb, an L fits by 185 lb and an M by 148 lb.
test("shirt sizes are equal steps in weight up from XXS, dated by the goal line", async () => {
  const kit = client();
  await kit("POST", "/api/register", { name: "Kit", password: "longenough", familyCode: "pancakes", ...BOXES });
  await kit("PUT", "/api/weights/2026-08-19", { weight_lb: 222 });
  assert.equal((await kit("GET", "/api/weights?today=2026-08-19")).body.shirt, null, "no shirt size given yet");
  assert.equal((await kit("PUT", "/api/shirt", { size: "Huge", weight_lb: 222 })).status, 400);

  assert.equal((await kit("PUT", "/api/shirt", { size: "XL", weight_lb: 222 })).body.user.shirt_size, "XL");
  let shirt = (await kit("GET", "/api/weights?today=2026-08-19")).body.shirt;
  assert.deepEqual(shirt.sizes.map((s) => [s.size, s.weight_lb, s.day]), [
    ["L", 185, null], ["M", 148, null], ["S", 111, null],
  ], "no plan: three sizes, no days");

  await kit("PUT", "/api/plan", samPlan({ start_day: "2026-08-19", goal_weight_lb: 140 }));
  shirt = (await kit("GET", "/api/weights?today=2026-08-19")).body.shirt;
  assert.deepEqual(shirt.sizes, [
    { size: "L", weight_lb: 185, day: "2026-12-25", reached: false },
    { size: "M", weight_lb: 148, day: "2027-05-30", reached: false },
  ], "sizes stop at the goal weight");

  await kit("PUT", "/api/weights/2026-12-10", { weight_lb: 184 });
  assert.equal((await kit("GET", "/api/weights?today=2026-12-10")).body.shirt.sizes[0].reached, true);

  assert.equal((await rae("GET", "/api/weights?today=2026-12-10")).body.shirt, null, "shirt sizes are per person");
  await kit("DELETE", "/api/shirt");
  assert.equal((await kit("GET", "/api/weights?today=2026-12-10")).body.shirt, null);
});

// 300 lb falling 1% a week is 300 * (1 - 0.01/7)^70 = 271.4 lb after 10 weeks, so asking for
// 271.5 lb in 70 days should come back as a pace just under 1%, and asking sooner is accepted
// with a pace above 1%, which is flagged as faster than usually advised, not refused.
test("a pace can be picked as a goal weight and the date to reach it by", async () => {
  const ann = client();
  await ann("POST", "/api/register", { name: "Ann", password: "longenough", familyCode: "pancakes", ...BOXES });
  const byDate = (over = {}) => {
    const { pace_pct, ...plan } = samPlan({ start_day: "2026-09-01", goal_weight_lb: 280, goal_day: "2027-03-02", ...over });
    return plan;
  };

  let res = await ann("PUT", "/api/plan", byDate());
  assert.equal(res.status, 400, "no weight logged, so no pace can be worked out");
  assert.match(res.body.error, /Log your weight/);
  await ann("PUT", "/api/weights/2026-09-01", { weight_lb: 300 });

  assert.equal((await ann("PUT", "/api/plan", byDate({ goal_weight_lb: null }))).status, 400, "needs a goal weight");
  assert.equal((await ann("PUT", "/api/plan", byDate({ goal_day: "2026-09-01" }))).status, 400, "the date must be later");
  assert.equal((await ann("PUT", "/api/plan", byDate({ goal_weight_lb: 300 }))).status, 400, "nothing to lose");

  res = await ann("PUT", "/api/plan", byDate({ goal_weight_lb: 271.5, goal_day: "2026-10-01" }));
  assert.equal(res.status, 200, "faster than 1% a week is no longer refused");
  assert.ok(res.body.user.pace_pct > 1, `pace ${res.body.user.pace_pct}`);
  assert.equal(res.body.user.pace_faster_than_advised, true);
  res = await ann("PUT", "/api/plan", byDate({ goal_weight_lb: 271.5, goal_day: "2026-11-10" }));
  assert.equal(res.status, 200);
  assert.ok(Math.abs(res.body.user.pace_pct - 1) < 0.01, `pace ${res.body.user.pace_pct}`);
  assert.equal(res.body.user.pace_faster_than_advised, false, "just under 1% is not flagged");

  // 182 days to lose 20 of 300 lb.
  res = await ann("PUT", "/api/plan", byDate());
  assert.equal(res.status, 200);
  assert.equal(res.body.user.goal_day, "2027-03-02");
  assert.ok(Math.abs(res.body.user.pace_pct - 0.2653) < 0.0005, `pace ${res.body.user.pace_pct}`);
  assert.equal((await ann("GET", "/api/me")).body.user.goal_day, "2027-03-02");
  assert.equal((await ann("GET", "/api/days/2027-03-01")).body.plan.goal_weight_lb, 280.1, "the day before");
  assert.equal((await ann("GET", "/api/days/2027-03-02")).body.plan.goal_weight_lb, 280, "the goal line lands on the date");

  res = await ann("PUT", "/api/plan", samPlan({ start_day: "2026-09-01", pace_pct: 0.5 }));
  assert.equal(res.body.user.goal_day, null, "choosing a pace again drops the date");
  assert.equal(res.body.user.pace_pct, 0.5);
});

// Barcodes. Jif's UPC-A is 051500255162; the others are textbook EAN-13 and EAN-8 codes.
const JIF_GTIN = "00051500255162";
const JIF = {
  name: "Creamy Peanut Butter", brand: "Jif", kcal_100g: 575.8, protein_100g: 21.2, carbs_100g: 24.2, fat_100g: 48.5,
  serving_g: 33, serving_text: "1 serving (33 g)", unit: "g", source: "off",
};
const UNKNOWN = "4006381333931"; // no outside database knows it
const KNOWN = "5901234123457"; // the outside databases know it
const EAN8 = "96385074";
const ownNumbers = (over = {}) => ({
  name: "Peanut butter", brand: "Jif", kcal_100g: 600, protein_100g: 20, carbs_100g: 20, fat_100g: 50,
  serving_g: 32, serving_text: "2 tbsp (32g)", unit: "g", source: "label", ...over,
});

test("a barcode needs a signed-in person and a real barcode number", async () => {
  assert.equal((await client()("GET", "/api/foods/barcode/051500255162")).status, 401);
  assert.equal((await client()("PUT", "/api/foods/barcode/051500255162", ownNumbers())).status, 401);
  assert.equal((await client()("POST", "/api/foods/label", { label: PHOTO })).status, 401);
  for (const bad of ["1234567", "123456789012345", "05150025516x", "051500255163"]) {
    const res = await hal("GET", `/api/foods/barcode/${bad}`);
    assert.equal(res.status, 400, bad);
  }
  assert.equal((await hal("PUT", "/api/foods/barcode/051500255163", ownNumbers())).status, 400, "a wrong check digit");
  assert.equal(outsideAsked.length, 0, "nothing malformed reaches the outside databases");
});

test("an outside hit is cached and served from the cache after that", async () => {
  outside.set(JIF_GTIN, JIF);
  const first = await hal("GET", "/api/foods/barcode/051500255162");
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.product, { barcode: "0051500255162", ...JIF, mine: false });
  assert.deepEqual(outsideAsked, [JIF_GTIN]);

  assert.equal((await rae("GET", "/api/foods/barcode/0051500255162")).body.product.kcal_100g, 575.8);
  assert.equal((await hal("GET", "/api/foods/barcode/051500255162")).body.product.source, "off");
  assert.equal(outsideAsked.length, 1, "the second and third lookups did not ask the outside databases");
});

test("a barcode nobody knows is a 404 that asks for the label", async () => {
  const res = await hal("GET", `/api/foods/barcode/${UNKNOWN}`);
  assert.equal(res.status, 404);
  assert.match(res.body.error, /label/);
});

test("my own numbers are saved, replaced on a second save, and come back as mine", async () => {
  assert.equal((await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ kcal_100g: 1000 }))).status, 400);
  assert.equal((await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ fat_100g: 120 }))).status, 400);
  assert.equal((await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ source: "off" }))).status, 400);
  assert.equal((await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ name: " " }))).status, 400);

  const saved = await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers());
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.product, { barcode: UNKNOWN, ...ownNumbers(), mine: true });
  const got = (await hal("GET", `/api/foods/barcode/${UNKNOWN}`)).body.product;
  assert.equal(got.mine, true);
  assert.equal(got.kcal_100g, 600);

  await hal("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ kcal_100g: 610 }));
  assert.equal((await hal("GET", `/api/foods/barcode/${UNKNOWN}`)).body.product.kcal_100g, 610);
});

test("another person gets my label numbers only when the outside databases miss", async () => {
  const fromLabel = await rae("GET", `/api/foods/barcode/${UNKNOWN}`);
  assert.equal(fromLabel.status, 200);
  assert.equal(fromLabel.body.product.source, "label");
  assert.equal(fromLabel.body.product.mine, false);
  assert.equal(fromLabel.body.product.kcal_100g, 610);

  outside.set(`0${KNOWN}`, { ...JIF, name: "Catalogue product", kcal_100g: 500 });
  await hal("PUT", `/api/foods/barcode/${KNOWN}`, ownNumbers());
  const catalogue = (await rae("GET", `/api/foods/barcode/${KNOWN}`)).body.product;
  assert.equal(catalogue.source, "off", "the outside database wins over Hal's label");
  assert.equal(catalogue.kcal_100g, 500);
  assert.equal((await hal("GET", `/api/foods/barcode/${KNOWN}`)).body.product.mine, true, "Hal still gets his own");

  const corrected = await hal("PUT", `/api/foods/barcode/${EAN8}`, ownNumbers({ source: "edit" }));
  assert.equal(corrected.body.product.barcode, EAN8);
  assert.equal((await rae("GET", `/api/foods/barcode/${EAN8}`)).status, 404, "a correction is never shown to others");
});

test("another person's numbers never change what I get", async () => {
  const raes = await rae("PUT", `/api/foods/barcode/${UNKNOWN}`, ownNumbers({ name: "Rae's numbers", kcal_100g: 100 }));
  assert.equal(raes.body.product.mine, true);
  const hals = (await hal("GET", `/api/foods/barcode/${UNKNOWN}`)).body.product;
  assert.equal(hals.kcal_100g, 610);
  assert.equal(hals.mine, true);
  assert.equal((await sam("GET", `/api/foods/barcode/${UNKNOWN}`)).body.product.name, "Rae's numbers", "the newest label");

  await rae("PUT", "/api/foods/barcode/051500255162", ownNumbers({ source: "edit", kcal_100g: 1 }));
  const jif = (await hal("GET", "/api/foods/barcode/051500255162")).body.product;
  assert.equal(jif.source, "off");
  assert.equal(jif.kcal_100g, 575.8);
});

test("a UPC-A, its EAN-13 form and its 14-digit form are one product", async () => {
  const max = client();
  await max("POST", "/api/register", { name: "Max", password: "longenough", familyCode: "pancakes", ...BOXES });
  await max("PUT", "/api/foods/barcode/051500255162", ownNumbers({ source: "edit", kcal_100g: 590 }));
  for (const code of ["051500255162", "0051500255162", "00051500255162"]) {
    const p = (await max("GET", `/api/foods/barcode/${code}`)).body.product;
    assert.deepEqual([p.barcode, p.kcal_100g, p.mine], ["0051500255162", 590, true], code);
  }
});

test("reading a label needs a label photo, counts toward the AI cap, and saves nothing", async () => {
  const kim = client();
  await kim("POST", "/api/register", { name: "Kim", password: "longenough", familyCode: "pancakes", ...BOXES });
  const none = await kim("POST", "/api/foods/label", { barcode: UNKNOWN, front: PHOTO });
  assert.equal(none.status, 400);
  assert.match(none.body.error, /nutrition label/);
  assert.equal((await kim("POST", "/api/foods/label", { label: "data:text/html;base64,AAAA" })).status, 400);
  assert.equal((await kim("POST", "/api/foods/label", { label: PHOTO, barcode: "123" })).status, 400);

  const read = await kim("POST", "/api/foods/label", { barcode: UNKNOWN, label: PHOTO, front: PHOTO });
  assert.equal(read.status, 200);
  assert.equal(read.body.label.name, "Sample peanut butter (fake AI)");
  assert.equal(read.body.label.calories, 190);
  // 190 kcal, 7 g protein, 8 g carbs and 16 g fat in 32 g.
  assert.deepEqual(read.body.per_100, { kcal_100g: 593.8, protein_100g: 21.9, carbs_100g: 25, fat_100g: 50 });
  assert.equal((await kim("GET", `/api/foods/barcode/${UNKNOWN}`)).body.product.mine, false, "the read saved nothing");

  assert.equal((await kim("POST", "/api/analyze", { note: "toast" })).status, 200);
  const capped = await kim("POST", "/api/foods/label", { label: PHOTO });
  assert.equal(capped.status, 429, "a label read and an estimate used both of the day's calls");
  assert.match(capped.body.error, /by hand/);
  assert.equal((await kim("GET", "/api/usage")).body.estimates, 2);
});

test("a label read with no barcode is held to the cap, and what comes of it is an ordinary meal and no product (issue #207)", async () => {
  const lou = client();
  const moe = client();
  await lou("POST", "/api/register", { name: "Lou", password: "longenough", familyCode: "pancakes", ...BOXES });
  await moe("POST", "/api/register", { name: "Moe", password: "longenough", familyCode: "pancakes", ...BOXES });
  const louId = (await lou("GET", "/api/me")).body.user.id;
  const products = () => db.prepare("SELECT COUNT(*) AS n FROM products").get().n;
  const before = products();
  const calls = (id) => db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE user_id = ?").get(id).n;

  // The read: no barcode at all, then null is not a barcode.
  assert.equal((await lou("POST", "/api/foods/label", { label: PHOTO, barcode: null })).status, 400);
  const read = await lou("POST", "/api/foods/label", { label: PHOTO });
  assert.equal(read.status, 200);
  assert.equal(read.body.label.calories, 190);
  assert.equal(calls(louId), 1, "the read is recorded in ai_calls");
  assert.equal((await lou("GET", "/api/usage")).body.estimates, 1, "and uses one of the day's estimates");
  assert.equal(products(), before, "it saves nothing");

  // What the page then saves is the ordinary meal route, with the amount eaten worked out in the page.
  const saved = await lou("POST", "/api/meals", {
    day: "2026-12-02", source: "manual", title: "Sample peanut butter", note: "",
    items: [{ name: "Sample peanut butter", portion: "1 serving (32 g)", grams: 32, calories: 190, protein_g: 7, carbs_g: 8, fat_g: 16 }],
  });
  assert.equal(saved.status, 201);
  assert.equal(products(), before, "no product is kept: there is no barcode to keep it under");
  const day = (await lou("GET", "/api/days/2026-12-02")).body;
  assert.equal(day.meals.length, 1);
  assert.equal(day.meals[0].items[0].calories, 190);
  assert.equal((await moe("GET", "/api/days/2026-12-02")).body.meals.length, 0, "it is Lou's alone");
  assert.equal((await moe("GET", "/api/usage")).body.estimates, 0, "and Lou's read used none of Moe's calls");

  // Over the cap it is refused like any other call, and it is Lou's cap, not Moe's.
  assert.equal((await lou("POST", "/api/foods/label", { label: PHOTO })).status, 200);
  const capped = await lou("POST", "/api/foods/label", { label: PHOTO });
  assert.equal(capped.status, 429);
  assert.equal((await moe("POST", "/api/foods/label", { label: PHOTO })).status, 200);

  // A body over the photo limit is cut off, and signed out is turned away.
  const huge = await lou("POST", "/api/foods/label", { label: `data:image/jpeg;base64,${"A".repeat(9 * 1024 * 1024)}` });
  assert.equal(huge.status, 413);
  assert.equal((await client()("POST", "/api/foods/label", { label: PHOTO })).status, 401);
});

test("a label read takes a photo of up to MAX_IMAGE_BASE64, and refuses a larger one of the label or of the front before it spends a call", async () => {
  const val = client();
  await val("POST", "/api/register", { name: "Val", password: "longenough", familyCode: "pancakes", ...BOXES });
  // Each body here is under the 8 MB the route's body reader takes, so the refusals are the route's own.
  const photoOf = (length) => `data:image/jpeg;base64,${"/9j/".padEnd(length, "A")}`;
  const over = photoOf(MAX_IMAGE_BASE64 + 4);
  for (const body of [{ label: over }, { label: PHOTO, front: over }]) {
    const res = await val("POST", "/api/foods/label", body);
    assert.deepEqual([res.status, res.body], [413, { error: "That photo is too large." }], Object.keys(body).join(" and "));
  }
  assert.equal((await val("GET", "/api/usage")).body.estimates, 0, "neither used one of the day's calls");
  assert.equal((await val("POST", "/api/foods/label", { label: photoOf(MAX_IMAGE_BASE64) })).status, 200);
});

test("a photo for the AI must be the type it says it is, and junk is refused before it spends a call", async () => {
  const uma = client();
  await uma("POST", "/api/register", { name: "Uma", password: "longenough", familyCode: "pancakes", ...BOXES });
  const PNG = dataUrl("png", PNG_BYTES);
  const WEBP = dataUrl("webp", Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]));
  const refused = [HTML_AS_JPEG, dataUrl("jpeg", PNG_BYTES), dataUrl("png", [0xff, 0xd8, 0xff, 0xe0]), dataUrl("webp", "RIFF\0\0\0\0WEBX"), "data:image/png;base64,="];
  for (const image of refused) {
    const res = await uma("POST", "/api/analyze", { image });
    assert.equal(res.status, 400, image.slice(0, 40));
    assert.equal(res.body.error, "image: That is not a photo.");
  }
  const label = await uma("POST", "/api/foods/label", { label: HTML_AS_JPEG });
  assert.equal(label.status, 400);
  assert.equal(label.body.error, "label: That is not a photo.");
  const front = await uma("POST", "/api/foods/label", { label: PHOTO, front: HTML_AS_JPEG });
  assert.equal(front.status, 400);
  assert.equal(front.body.error, "front: That is not a photo.");

  // Every type the AI takes still goes through, and none of the refusals above used one of the day's two calls.
  assert.equal((await uma("POST", "/api/analyze", { image: PNG })).status, 200);
  assert.equal((await uma("POST", "/api/foods/label", { label: WEBP, front: REAL_JPEG })).status, 200);
  assert.equal((await uma("POST", "/api/analyze", { image: PHOTO })).status, 429);
  assert.equal((await uma("GET", "/api/usage")).body.estimates, 2);
});

test("only an admin gets every model's estimate, and the host alone decides who is one", async () => {
  const ann = client();
  const bo = client();
  const annId = (await ann("POST", "/api/register", { name: "Root Ann", password: "longenough", familyCode: "pancakes", ...BOXES })).body.user.id;
  await bo("POST", "/api/register", { name: "Plain Bo", password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal((await ann("GET", "/api/me")).body.user.role, "user", "a new account is an ordinary user");

  const plain = await bo("POST", "/api/analyze", { note: "toast" });
  assert.equal(plain.status, 200);
  assert.equal(plain.body.comparison, undefined, "an ordinary user gets one estimate");

  setAdmins(db, [annId]);
  assert.equal((await ann("GET", "/api/me")).body.user.role, "admin");
  assert.equal((await bo("GET", "/api/me")).body.user.role, "user");

  const first = await ann("POST", "/api/analyze", { image: PHOTO, note: "extra butter" });
  assert.equal(first.status, 200);
  const { id, results } = first.body.comparison;
  assert.deepEqual(results.map((r) => r.model), ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  assert.deepEqual(first.body.estimate, results[0].estimate, "the estimate is the usual model's");
  assert.equal(results[0].estimate.items[0].calories, 280);
  assert.equal(results[1].estimate.items[0].calories, 252, "each model's own numbers come back");
  assert.ok(Math.abs(results[1].cost_usd - 0.009) < 1e-9, "2000 in and 500 out on Sonnet 5.5");
  assert.equal(results[1].answered_by, "claude-sonnet-5-5");
  assert.equal(results[2].error, "The AI had a problem. Try again.", "one model failing does not fail the others");
  assert.equal(results[2].estimate, undefined);

  // The cap is 2 a day. A comparison is one call toward it, though it made two that worked.
  assert.equal((await ann("POST", "/api/analyze", { note: "two eggs" })).status, 200);
  assert.equal((await ann("POST", "/api/analyze", { note: "toast" })).status, 429);
  const use = (await ann("GET", "/api/usage")).body;
  assert.equal(use.estimates, 4, "every call that worked is in the usage total");
  assert.ok(Math.abs(use.cost_usd - 2 * (0.009 + 0.009)) < 1e-9);

  // Saving the meal ties it to the comparison, with the model the person started from.
  const comparison = () => db.prepare("SELECT user_id, has_photo, note, meal_id, picked_model FROM comparisons WHERE id = ?").get(id);
  assert.deepEqual({ ...comparison() }, { user_id: annId, has_photo: 1, note: "extra butter", meal_id: null, picked_model: null });
  const theirs = await bo("POST", "/api/meals", meal({ comparison_id: id, picked_model: "claude-sonnet-5-6" }));
  assert.equal(theirs.status, 201);
  assert.equal(comparison().meal_id, null, "nobody else can attach a meal to it");
  const saved = await ann("POST", "/api/meals", meal({ comparison_id: id, picked_model: "claude-sonnet-5-5" }));
  assert.deepEqual([comparison().meal_id, comparison().picked_model], [saved.body.id, "claude-sonnet-5-5"]);
  const kept = db.prepare("SELECT model, estimate IS NOT NULL AS answered, error FROM comparison_results WHERE comparison_id = ? ORDER BY rowid").all(id);
  assert.deepEqual(kept.map((r) => [r.model, r.answered]), [["claude-sonnet-5-6", 1], ["claude-sonnet-5-5", 1], ["claude-haiku-5-5", 0]]);

  setAdmins(db, []);
  assert.equal((await ann("GET", "/api/me")).body.user.role, "user", "leaving an account off the list demotes it");
});

test("a backup warning reaches an admin's Today and nobody else's", async () => {
  const ann = client();
  const bo = client();
  const annId = (await ann("POST", "/api/register", { name: "Backup Ann", password: "longenough", familyCode: "pancakes", ...BOXES })).body.user.id;
  await bo("POST", "/api/register", { name: "Backup Bo", password: "longenough", familyCode: "pancakes", ...BOXES });
  setAdmins(db, [annId]);

  assert.equal((await ann("GET", "/api/days/2026-11-29")).body.backup_warning, null, "healthy backups say nothing");
  backupWarning = "The database is not being backed up. The last backup was stored on 2026-11-27 09:00 UTC.";
  assert.equal((await ann("GET", "/api/days/2026-11-29")).body.backup_warning, backupWarning);
  assert.equal("backup_warning" in (await bo("GET", "/api/days/2026-11-29")).body, false);

  backupWarning = null;
  setAdmins(db, []);
});

test("a day must be a real date from 2000 to 2100, and an odd one saved before can still be removed (#79)", async () => {
  const dee = client();
  const id = (await dee("POST", "/api/register", { name: "Dee", password: "longenough", familyCode: "pancakes", ...BOXES })).body.user.id;
  for (const day of ["9999-99-99", "2026-13-45", "2026-02-30", "2026-02-29", "0000-00-00", "1999-12-31", "2101-01-01"]) {
    const weight = await dee("PUT", `/api/weights/${day}`, { weight_lb: 180 });
    assert.equal(weight.status, 400, day);
    assert.equal(weight.body.error, "That is not a real date from 2000 to 2100.", day);
    assert.equal((await dee("POST", "/api/meals", meal({ day }))).body.error, "day: That is not a real date from 2000 to 2100.", day);
    assert.equal((await dee("GET", `/api/days/${day}`)).status, 400, day);
  }
  for (const day of ["2026-02-28", "2024-02-29", "2000-01-01", "2100-12-31"]) {
    assert.equal((await dee("PUT", `/api/weights/${day}`, { weight_lb: 180 })).status, 200, day);
  }
  assert.equal((await dee("GET", "/api/weights?today=2026-02-30")).status, 400);
  assert.equal((await dee("PUT", "/api/plan", samPlan({ start_day: "2026-02-30" }))).status, 400);

  // Rows saved on an impossible day before the rule: the weigh-in is listed and can be deleted
  // by its day, and the meal can be deleted by its id.
  db.prepare("INSERT INTO weights (user_id, day, weight_lb) VALUES (?, '9999-99-99', 180)").run(id);
  assert.equal((await dee("GET", "/api/weights")).body.weights[0].day, "9999-99-99");
  assert.equal((await dee("DELETE", "/api/weights/9999-99-99")).status, 200);
  assert.equal((await dee("GET", "/api/weights")).body.weights[0].day, "2100-12-31");
  const odd = db.prepare("INSERT INTO meals (user_id, day, title, source) VALUES (?, '2026-13-45', 'Odd', 'manual')").run(id);
  assert.equal((await dee("DELETE", `/api/meals/${odd.lastInsertRowid}`)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meals WHERE user_id = ?").get(id).n, 0);
});

test("the weight log is quick with years of weigh-ins, and its averages are what they were (#78)", async () => {
  const yan = client();
  const id = (await yan("POST", "/api/register", { name: "Yan", password: "longenough", familyCode: "pancakes", ...BOXES })).body.user.id;
  // Each average is of the weigh-ins in the 7 days ending on it. 2026-10-08's is 10-03, 10-07
  // and its own, (199 + 198.4 + 197) / 3 = 198.13; 2026-10-15's week has only itself.
  for (const [day, weight_lb] of [["2026-10-01", 200], ["2026-10-03", 199], ["2026-10-07", 198.4], ["2026-10-08", 197], ["2026-10-15", 196]]) {
    await yan("PUT", `/api/weights/${day}`, { weight_lb });
  }
  assert.deepEqual((await yan("GET", "/api/weights")).body.weights.map((w) => [w.day, w.avg_lb]), [
    ["2026-10-15", 196], ["2026-10-08", 198.1], ["2026-10-07", 199.1], ["2026-10-03", 199.5], ["2026-10-01", 200],
  ]);

  // On a log with gaps, in any order, every average is what weightOn gives for its day.
  let seed = 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let time = Date.UTC(2025, 0, 1);
  const weights = Array.from({ length: 300 }, () => {
    time += 86_400_000 * (1 + Math.floor(rand() * 4));
    return { day: new Date(time).toISOString().slice(0, 10), weight_lb: 150 + rand() * 50 };
  });
  for (let i = weights.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [weights[i], weights[j]] = [weights[j], weights[i]];
  }
  for (const row of weightReport({}, weights, null).weights) {
    assert.equal(row.avg_lb, Math.round(weightOn(weights, row.day) * 10) / 10, row.day);
  }

  // Eleven years of daily weigh-ins, put straight into the database. This took 15 seconds before.
  const insert = db.prepare("INSERT INTO weights (user_id, day, weight_lb) VALUES (?, ?, ?)");
  for (let i = 0; i < 4000; i++) {
    insert.run(id, new Date(Date.UTC(2015, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), 250 - i / 100);
  }
  const started = performance.now();
  const log = await yan("GET", "/api/weights?today=2026-10-15");
  const ms = performance.now() - started;
  assert.equal(log.status, 200);
  assert.equal(log.body.weights.length, 365);
  assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
});

// ---------- what one account may store (issue #32 finding 10) ----------
//
// A second server with its own database and tiny limits, so each one is reached in a few
// requests. The photos here are 15 bytes, so two fit in 40 bytes and a third does not. Bea
// is someone else on that server, to show each limit is per person.
const TINY = { mealsPerDay: 3, mealsPer24h: 8, meals: 10, photoBytes: 40, weights: 3, products: 3, sessions: 3 };
let tiny;
before(async () => {
  const tinyDb = openDb(":memory:");
  const app = createApp({
    db: tinyDb, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, limits: TINY,
  });
  const listening = await listenOn(app);
  tiny = { db: tinyDb, server: listening, base: `http://127.0.0.1:${listening.address().port}` };
  tiny.bea = await tinyPerson("Bea");
});
after(() => tiny.server.close());

/** Signs a new person up on the small-limits server. Their account id is on the returned phone. */
async function tinyPerson(name) {
  const phone = client(tiny.base);
  const res = await phone("POST", "/api/register", { name, password: "longenough", familyCode: "pancakes", ...BOXES });
  assert.equal(res.status, 201);
  phone.id = res.body.user.id;
  return phone;
}
const tinyCount = (sql, ...args) => tiny.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;
/** A JPEG `n` bytes long: the bytes a JPEG starts with, then `fill`, so photos can be told apart. */
const jpegOf = (n, fill) => dataUrl("jpeg", [0xff, 0xd8, 0xff, ...Array(n - 3).fill(fill)]);

test("a day holds only so many meals; at the limit edits, deletes and other people still work", async () => {
  const mo = await tinyPerson("Mo");
  const day = "2026-11-10";
  const ids = [];
  for (let i = 0; i < TINY.mealsPerDay; i++) {
    const res = await mo("POST", "/api/meals", meal({ day, thumb: PHOTO }));
    assert.equal(res.status, 201);
    ids.push(res.body.id);
  }
  // Refused whole: no meal, no foods, no copied photo.
  const refused = await mo("POST", "/api/meals", meal({ day, thumb_from: ids[0] }));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "A day can hold 3 meals, and this day is full.");
  assert.equal(tinyCount("meals WHERE user_id = ?", mo.id), 3);
  assert.equal(tinyCount("meal_items JOIN meals ON meals.id = meal_id WHERE user_id = ?", mo.id), 3);

  const edited = await mo("PUT", `/api/meals/${ids[0]}`, meal({ day, title: "Edited" }));
  assert.deepEqual([edited.status, edited.body], [200, { id: ids[0], photos_removed: 0 }], "a meal on a full day can be edited");
  // Moved onto the full day from another, a meal is refused and stays where it was.
  const elsewhere = (await mo("POST", "/api/meals", meal({ day: "2026-11-11" }))).body.id;
  assert.equal((await mo("PUT", `/api/meals/${elsewhere}`, meal({ day }))).status, 429);
  assert.equal((await mo("GET", "/api/days/2026-11-11")).body.meals.length, 1);

  assert.equal((await mo("DELETE", `/api/meals/${ids[1]}`)).status, 200);
  assert.equal((await mo("POST", "/api/meals", meal({ day }))).status, 201, "deleting one made room");
  assert.equal((await tiny.bea("POST", "/api/meals", meal({ day }))).status, 201, "the limit is per person");
});

test("only so many meals can be made in 24 hours, timed by the server, not the phone", async () => {
  const kai = await tinyPerson("Kai");
  const ids = [];
  for (let i = 1; i <= TINY.mealsPer24h; i++) ids.push((await kai("POST", "/api/meals", meal({ day: `2026-10-0${i}` }))).body.id);
  // A time sent with the meal is ignored: the database sets when each row was made.
  const refused = await kai("POST", "/api/meals", meal({ day: "2026-10-09", created_at: "2000-01-01 00:00:00" }));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "You have logged 8 meals in the last 24 hours, the most an account can. Try again later.");
  assert.equal(tinyCount("meals WHERE user_id = ?", kai.id), 8);
  assert.equal((await kai("PUT", `/api/meals/${ids[0]}`, meal({ day: "2026-10-01", title: "Edited" }))).status, 200);

  // Two made 25 hours ago have left the window, so two more fit, and no more.
  tiny.db.prepare("UPDATE meals SET created_at = datetime('now', '-25 hours') WHERE id IN (?, ?)").run(ids[0], ids[1]);
  assert.equal((await kai("POST", "/api/meals", meal({ day: "2026-10-09" }))).status, 201);
  assert.equal((await kai("POST", "/api/meals", meal({ day: "2026-10-09" }))).status, 201);
  assert.match((await kai("POST", "/api/meals", meal({ day: "2026-10-09" }))).body.error, /in the last 24 hours/);
  assert.equal((await tiny.bea("POST", "/api/meals", meal({ day: "2026-10-09" }))).status, 201, "the limit is per person");
});

test("an account holds only so many meals in all", async () => {
  const lu = await tinyPerson("Lu");
  const ids = [];
  for (let i = 0; i < TINY.meals; i++) {
    ids.push((await lu("POST", "/api/meals", meal({ day: `2026-09-1${i}` }))).body.id);
    // Made long ago, so that only the total is in play.
    tiny.db.prepare("UPDATE meals SET created_at = datetime('now', '-30 days') WHERE id = ?").run(ids[i]);
  }
  const refused = await lu("POST", "/api/meals", meal({ day: "2026-09-20" }));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "Your account holds 10 meals, the most it can. Delete some old ones to log more.");
  assert.equal((await lu("PUT", `/api/meals/${ids[0]}`, meal({ day: "2026-09-10", title: "Edited" }))).status, 200);
  assert.equal((await lu("DELETE", `/api/meals/${ids[1]}`)).status, 200);
  assert.equal((await lu("POST", "/api/meals", meal({ day: "2026-09-20" }))).status, 201, "deleting one made room");
  assert.equal((await tiny.bea("POST", "/api/meals", meal({ day: "2026-09-20" }))).status, 201, "the limit is per person");
});

test("past the photo limit, the photos come off the oldest meals; the meals and their foods stay", async () => {
  const ro = await tinyPerson("Ro");
  const beas = (await tiny.bea("POST", "/api/meals", meal({ day: "2026-01-01", thumb: jpegOf(15, 9) }))).body.id;
  const save = async (day, over = {}) => (await ro("POST", "/api/meals", meal({ day, thumb: jpegOf(15, 1), ...over }))).body;
  const photos = async (...saved) =>
    Promise.all(saved.map(async (m) => (await ro("GET", `/api/meals/${m.id}/thumb`)).status === 200));

  const m1 = await save("2026-11-10");
  const m2 = await save("2026-11-05");
  assert.deepEqual([m1.photos_removed, m2.photos_removed], [0, 0], "two fit");
  // The third does not. The oldest by day goes, though it was saved after m1.
  const m3 = await save("2026-11-05");
  assert.equal(m3.photos_removed, 1);
  assert.deepEqual(await photos(m1, m2, m3), [true, false, true], "the new meal keeps its photo");
  const m4 = await save("2026-11-10");
  assert.deepEqual(await photos(m1, m3, m4), [true, false, true]);
  // On the same day, the meal saved first goes first.
  const m5 = await save("2026-11-20");
  assert.deepEqual(await photos(m1, m4, m5), [false, true, true]);
  // A copied photo counts too, and the meal just saved keeps its photo even on the oldest day of all.
  const m6 = await save("2026-11-01", { thumb: undefined, thumb_from: m5.id });
  assert.equal(m6.photos_removed, 1);
  assert.deepEqual(await photos(m4, m5, m6), [false, true, true]);
  // A new photo on an edit makes room the same way: m2 gets one, and m6, now the oldest, loses its.
  const edit = await ro("PUT", `/api/meals/${m2.id}`, meal({ day: "2026-11-05", thumb: jpegOf(15, 2) }));
  assert.deepEqual([edit.status, edit.body.photos_removed], [200, 1]);
  assert.deepEqual(await photos(m2, m5, m6), [true, true, false]);
  assert.equal((await save("2026-11-21", { thumb: null })).photos_removed, 0, "a meal with no photo takes none off");
  assert.equal(tiny.db.prepare("SELECT SUM(length(thumb)) AS bytes FROM meals WHERE user_id = ?").get(ro.id).bytes, 30);

  // Only the photos went. The meals are all there with their foods, shown with no photo.
  const day = (await ro("GET", "/api/days/2026-11-10")).body.meals;
  assert.deepEqual(day.map((m) => [m.id, m.has_thumb]), [[m1.id, false], [m4.id, false]]);
  for (const m of day) assert.deepEqual(m.items, [{ ...meal().items[0], grams: null }]);
  assert.equal(tinyCount("meals WHERE user_id = ?", ro.id), 7);
  assert.equal((await tiny.bea("GET", `/api/meals/${beas}/thumb`)).status, 200, "nobody else's photo is touched");
});

test("a weight log holds only so many days; a day already logged can still be changed or deleted", async () => {
  const wes = await tinyPerson("Wes");
  for (const day of ["2026-11-01", "2026-11-02", "2026-11-03"]) {
    assert.equal((await wes("PUT", `/api/weights/${day}`, { weight_lb: 200 })).status, 200);
  }
  const refused = await wes("PUT", "/api/weights/2026-11-04", { weight_lb: 199 });
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "Your weight log holds 3 weigh-ins, the most it can. Delete an old one to add a day.");
  assert.equal((await wes("PUT", "/api/weights/2026-11-03", { weight_lb: 198 })).status, 200);
  assert.deepEqual((await wes("GET", "/api/weights")).body.weights.map((w) => [w.day, w.weight_lb]), [
    ["2026-11-03", 198], ["2026-11-02", 200], ["2026-11-01", 200],
  ]);
  assert.equal((await wes("DELETE", "/api/weights/2026-11-01")).status, 200);
  assert.equal((await wes("PUT", "/api/weights/2026-11-04", { weight_lb: 199 })).status, 200, "deleting one made room");
  assert.equal((await tiny.bea("PUT", "/api/weights/2026-11-04", { weight_lb: 150 })).status, 200, "the limit is per person");
});

test("a person can keep their own numbers for only so many barcodes, and can always change them", async () => {
  const pia = await tinyPerson("Pia");
  for (const code of [UNKNOWN, KNOWN, EAN8]) {
    assert.equal((await pia("PUT", `/api/foods/barcode/${code}`, ownNumbers())).status, 200, code);
  }
  const refused = await pia("PUT", "/api/foods/barcode/051500255162", ownNumbers());
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "You have saved your own numbers for 3 products, the most an account can.");
  const edited = await pia("PUT", `/api/foods/barcode/${KNOWN}`, ownNumbers({ kcal_100g: 650 }));
  assert.deepEqual([edited.status, edited.body.product.kcal_100g], [200, 650]);
  assert.equal(tinyCount("products WHERE user_id = ?", pia.id), 3);
  assert.equal((await tiny.bea("PUT", "/api/foods/barcode/051500255162", ownNumbers())).status, 200, "the limit is per person");
});

test("signing in keeps only a person's newest sessions, and clears out everyone's expired ones", async () => {
  const tess = await tinyPerson("Tess");
  tiny.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('long expired', ?, 1)").run(tiny.bea.id);
  const phones = [];
  for (let i = 0; i < TINY.sessions; i++) {
    const phone = client(tiny.base);
    assert.equal((await phone("POST", "/api/login", { name: "Tess", password: "longenough" })).status, 200);
    phones.push(phone);
  }
  // Four sessions were made and three are kept: the first, from signing up, is signed out.
  assert.equal(tinyCount("sessions WHERE user_id = ?", tess.id), TINY.sessions);
  assert.equal((await tess("GET", "/api/me")).status, 401);
  for (const phone of phones) assert.equal((await phone("GET", "/api/me")).status, 200);
  assert.equal(tinyCount("sessions WHERE token_hash = 'long expired'"), 0);
  assert.equal((await tiny.bea("GET", "/api/me")).status, 200, "nobody else is signed out");
});

// ---------- deleting an account (issue #32 finding 12) ----------

// Which of each table's rows are one person's (? is their id). Every table must be here, so a
// new table fails these tests until someone says whose rows it holds. "0": nobody's.
const OWNED_BY = {
  users: "id = ?",
  sessions: "user_id = ?",
  meals: "user_id = ?",
  meal_items: "meal_id IN (SELECT id FROM meals WHERE user_id = ?)",
  weights: "user_id = ?",
  special_dates: "user_id = ?",
  health_consents: "user_id = ?", // each consent to the collection of health data (issue #260)
  ai_calls: "user_id = ?",
  products: "user_id = ?",
  label_reports: "user_id = ?", // the labels of other people they reported
  serving_guesses: "user_id = ?",
  comparisons: "user_id = ?",
  comparison_results: "comparison_id IN (SELECT id FROM comparisons WHERE user_id = ?)",
  identities: "user_id = ?",
  feedback: "user_id = ?",
  food_lookups: "user_id = ?",
  pending_signups: "(provider, subject) IN (SELECT provider, subject FROM identities WHERE user_id = ?)",
  ai_spend: "0", // no person on it, so every row stays
  signup_days: "0", // the same: a count per day
  outside_misses: "0", // the same: a barcode and when it was asked about
  off_products: "0", // the same: Open Food Facts' products, cached for everyone (issue #120)
  photo_tags: "meal_id IN (SELECT id FROM meals WHERE user_id = ?)",
  photo_blobs: "user_id = ?", // a meal photo kept in Blob Storage: its name and size (issue #138)
  photo_deletes: "0", // no person on it: the random names of photos waiting to be deleted from Blob Storage
  // A deleted account's number and the time, waiting to be recorded beside the backups (issue
  // #258): never there while the account is, so nobody's here; the deletion test checks it.
  deletion_records: "0",
  mail_tokens: "user_id = ?", // the links emailed to confirm an address or reset a password (issue #5)
  mail_days: "0", // no person on it: how many emails went each UTC day
  seats: "user_id = ?", // a seat in the free AI program (issue #65)
  export_days: "user_id = ?", // photo downloads started on a UTC day (issue #287)
  rename_days: "user_id = ?", // new names tried in Settings on a UTC day (#336)
  ai_program: "0", // no person on it: the free AI program's numbers (issue #65)
  sqlite_sequence: "0",
};
const hex = (key, value) => (value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value);
/** Every table's rows, as text: the person's own (`mine`), or everyone else's. */
function rowsBy(id, mine) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name);
  assert.deepEqual(tables, Object.keys(OWNED_BY).sort(), "say whose rows a new table holds");
  return Object.fromEntries(
    tables.map((t) => {
      // COALESCE, because a catalogue product's NULL user_id makes "user_id = ?" NULL, not false.
      const where = OWNED_BY[t] === "0" ? (mine ? "0" : "1") : mine ? OWNED_BY[t] : `NOT COALESCE((${OWNED_BY[t]}), 0)`;
      const args = where.includes("?") ? [id] : [];
      return [t, db.prepare(`SELECT * FROM "${t}" WHERE ${where} ORDER BY rowid`).all(...args).map((r) => JSON.stringify(r, hex))];
    }),
  );
}
/** One browser holding one session cookie, which it keeps whatever the server says; and its cookie from a sign-up or sign-in. */
const holding = (cookie, root = base) => async (method, url, body) => {
  const res = await fetch(root + url, {
    method,
    headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const isJson = res.headers.get("content-type")?.includes("json");
  return { status: res.status, setCookies: res.headers.getSetCookie(), body: isJson ? await res.json() : null };
};
async function sessionFor(url, name, root = base) {
  const res = await fetch(root + url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
  });
  assert.ok(res.ok, `${url} ${name}: ${res.status}`);
  return { cookie: res.headers.getSetCookie().find((c) => c.startsWith("sid=")).split(";")[0], id: (await res.json()).user.id };
}
const OWN_LABEL = "9780201379624"; // a barcode only Dell reads a label for
const spendTotals = () => db.prepare("SELECT COUNT(*) AS n, SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM ai_spend").get();

test("deleting an account with its password takes every row the person had, and nothing of anyone else's", async () => {
  const { cookie, id } = await sessionFor("/api/register", "Dell");
  const dell = holding(cookie);
  // Something in every table. A comparison is an admin's, so Dell is one for that call only.
  assert.equal((await dell("PUT", "/api/me", { calorie_goal: 1800 })).status, 200);
  setAdmins(db, [id]);
  const compared = (await dell("POST", "/api/analyze", { image: PHOTO, note: "for the comparison" })).body.comparison;
  setAdmins(db, []);
  // A catalogue product with no serving, and the AI's guess at one, for Dell alone.
  db.prepare("INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g) VALUES ('00000012345670', 'Cookies', 480, 5, 65, 22)").run();
  assert.equal((await dell("POST", "/api/foods/barcode/12345670/serving-guess")).body.product.serving_guess.serving_g, 35);
  assert.equal((await dell("POST", "/api/foods/lookup", { food: "peanut butter" })).status, 200);
  const items = [meal().items[0], { name: "Beans", portion: "1 cup", grams: 170, calories: 230, protein_g: 15, carbs_g: 40, fat_g: 1 }];
  const saved = await dell("POST", "/api/meals", meal({ thumb: PHOTO, items, comparison_id: compared.id, picked_model: "claude-sonnet-5-6" }));
  assert.equal(saved.status, 201);
  const zip = await dell("GET", "/api/export/photos"); // counts one photo download (issue #287)
  assert.equal(zip.status, 200);
  assert.equal((await dell("PUT", "/api/weights/2026-11-29", { weight_lb: 190 })).status, 200);
  // A try at a new name, counted for the day (#336): Dell's own, so it signs in as Dell below.
  assert.equal((await dell("PUT", "/api/me/name", { name: "Dell", password: "longenough" })).status, 200);
  assert.equal((await dell("POST", "/api/special-dates", { name: "Dell's surgery", day: "2027-01-12" })).status, 201);
  assert.equal((await dell("POST", "/api/feedback", { message: "from Dell" })).status, 201);
  assert.equal((await dell("PUT", `/api/foods/barcode/${OWN_LABEL}`, ownNumbers({ name: "Dell's label" }))).status, 200);
  assert.equal((await dell("PUT", `/api/foods/barcode/${EAN8}`, ownNumbers({ source: "edit" }))).status, 200);
  db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', 'dell-google', ?, 'dell@example.com')").run(id);
  db.prepare(
    "INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('dell-pending', 'google', 'dell-google', 'dell@example.com', 'Dell', ?)",
  ).run(Math.floor(Date.now() / 1000) + 600);
  // An address and a link sent to it (this server sends no email, so they are written here).
  db.prepare("UPDATE users SET email = 'dell@example.com' WHERE id = ?").run(id);
  db.prepare(
    "INSERT INTO mail_tokens (id, secret, user_id, kind, email, expires_at) VALUES ('dell-link', 'dell-secret', ?, 'verify', 'dell@example.com', ?)",
  ).run(id, Math.floor(Date.now() / 1000) + 600);
  // A seat in the free AI program (issue #65), written here: this server has not started the program.
  db.prepare("INSERT INTO seats (user_id, since, how) VALUES (?, '2026-12-06 12:00:00', 'admin')").run(id);
  // A copy of the meal's photo in Blob Storage (issue #138), written here: this server keeps photos in the database.
  const blob = `${"D".repeat(32)}.jpg`;
  db.prepare("INSERT INTO photo_blobs (meal_id, user_id, name, bytes) VALUES (?, ?, ?, 1234)").run(saved.body.id, id, blob);
  const phone = holding((await sessionFor("/api/login", "Dell")).cookie); // a second browser
  // Someone else reads Dell's label for a barcode no database knows.
  assert.equal((await rae("GET", `/api/foods/barcode/${OWN_LABEL}`)).body.product.name, "Dell's label");

  // And Dell reports someone else's.
  assert.equal((await rae("PUT", "/api/foods/barcode/5901234123464", ownNumbers({ name: "Rae's label" }))).status, 200);
  const raes = (await dell("GET", "/api/foods/barcode/5901234123464")).body.product;
  assert.equal((await dell("POST", "/api/foods/barcode/5901234123464/report", { label_id: raes.label_id })).status, 201);

  const mine = rowsBy(id, true);
  for (const [table, rows] of Object.entries(mine)) {
    if (OWNED_BY[table] !== "0") assert.ok(rows.length > 0, `Dell has something in ${table}`);
  }
  assert.equal(mine.sessions.length, 2);
  assert.equal(mine.products.length, 2, "a label row and a correction");
  const others = rowsBy(id, false);
  assert.ok(others.off_products.length > 0, "there are catalogue rows to keep");
  const spent = spendTotals();

  const wrong = await dell("DELETE", "/api/me", { password: "not my password" });
  // wrong_password tells the page this 401 is not a session that has ended.
  assert.deepEqual([wrong.status, wrong.body], [401, { error: "Wrong password.", wrong_password: true }]);
  assert.equal((await dell("DELETE", "/api/me", { password: "p".repeat(201) })).body.wrong_password, true);
  assert.deepEqual(rowsBy(id, true), mine, "a wrong password deletes nothing");

  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  let deleted;
  try {
    deleted = await dell("DELETE", "/api/me", { password: "longenough" });
  } finally {
    console.log = log;
  }
  assert.deepEqual([deleted.status, deleted.body], [200, { ok: true }]);
  // The browser is signed out, as by signing out: its session and any half-finished Google sign-up.
  assert.ok(deleted.setCookies.some((c) => /^sid=; Path=\/; .*Max-Age=0/.test(c)), deleted.setCookies.join(" | "));
  assert.ok(deleted.setCookies.some((c) => /^signup=; Path=\/api\/signup; .*Max-Age=0/.test(c)));
  assert.equal(said.length, 1);
  assert.match(said[0], new RegExp(`^Account deleted: id ${id} at \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$`));

  for (const [table, rows] of Object.entries(rowsBy(id, true))) assert.deepEqual(rows, [], `nothing of Dell's is left in ${table}`);
  // The photo in Blob Storage is queued, by name alone, to be deleted from there after the commit.
  const after = rowsBy(id, false);
  assert.deepEqual(after.photo_deletes.slice(others.photo_deletes.length).map((r) => JSON.parse(r).name), [blob]);
  // And the deletion itself, by number and UTC time alone, to be recorded beside the backups (issue #258).
  const [record, ...more] = after.deletion_records.slice(others.deletion_records.length).map((r) => JSON.parse(r));
  assert.deepEqual(more, []);
  assert.deepEqual(Object.keys(record), ["id", "account_id", "deleted_at"]);
  assert.equal(record.account_id, id);
  assert.match(record.deleted_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual({ ...after, photo_deletes: others.photo_deletes, deletion_records: others.deletion_records }, others, "everyone else's rows are exactly as they were");
  // AI spend outlives the account: the ai_calls rows went, the rows with no person on them stayed.
  assert.deepEqual(spendTotals(), spent);
  assert.ok(spent.n >= 3, "Dell's three paid calls were among them");
  assert.deepEqual(db.prepare("PRAGMA table_info(ai_spend)").all().map((c) => c.name), ["id", "utc_day", "model", "input_tokens", "output_tokens", "extra", "free", "declined", "geo"]);

  // Both of Dell's old sessions are dead, and the label read is gone for everyone.
  assert.equal((await dell("GET", "/api/me")).status, 401);
  assert.equal((await phone("GET", "/api/me")).status, 401);
  assert.equal((await rae("GET", `/api/foods/barcode/${OWN_LABEL}`)).status, 404);

  // The name is free, and the new account is a new id that sees none of the old account.
  const again = await sessionFor("/api/register", "Dell");
  assert.ok(again.id > id, `${again.id} after ${id}: the newest id is not handed out again`);
  const fresh = holding(again.cookie);
  assert.deepEqual((await fresh("GET", "/api/days/2026-11-29")).body.meals, []);
  assert.deepEqual((await fresh("GET", "/api/weights")).body.weights, []);
  assert.equal((await fresh("GET", "/api/usage")).body.estimates, 0);
  assert.equal((await fresh("GET", "/api/me")).body.user.calorie_goal, 2000);
  assert.equal((await fresh("GET", `/api/foods/barcode/${EAN8}`)).status, 404, "the correction went with the account");
});

test("an admin cannot delete their own account here, even with the right password, and keeps everything", async () => {
  const { cookie, id } = await sessionFor("/api/register", "Ada Admin");
  const ada = holding(cookie);
  await ada("PUT", "/api/weights/2026-11-29", { weight_lb: 150 });
  setAdmins(db, [id]);
  try {
    const mine = rowsBy(id, true);
    const refused = await ada("DELETE", "/api/me", { password: "longenough" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "An admin account cannot be deleted here. The host has to take it off ADMIN_USER_IDS first.");
    // Refused before the password is looked at, so a wrong one is no 401 and costs no hash.
    assert.equal((await ada("DELETE", "/api/me", { password: "not my password" })).status, 409);
    assert.deepEqual(rowsBy(id, true), mine);
    assert.equal((await ada("GET", "/api/me")).body.user.role, "admin", "and is still signed in");
  } finally {
    setAdmins(db, []);
  }
  // Off the list, it is an ordinary account and can go.
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal((await ada("DELETE", "/api/me", { password: "longenough" })).status, 200);
  } finally {
    console.log = log;
  }
});

/** A server of its own with an empty database, so ids start at 1 and can be counted on. */
async function ownServer(options = {}) {
  const own = openDb(":memory:");
  const app = createApp({
    db: own, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
  const listening = await listenOn(app);
  return { db: own, at: `http://127.0.0.1:${listening.address().port}`, close: () => listening.close() };
}
/** Runs `fn` with console.log and console.error kept, not printed. */
async function hushed(fn) {
  const said = [];
  const [log, error] = [console.log, console.error];
  console.log = console.error = (...args) => said.push(args.map(String).join(" "));
  try {
    return await fn(said);
  } finally {
    [console.log, console.error] = [log, error];
  }
}

test("a photo address without its tag (a page from before the tag) is asked about every time, and never revalidates another photo", async () => {
  const site = await ownServer();
  try {
    const thumb = async (cookie, id, held) => {
      const res = await fetch(`${site.at}/api/meals/${id}/thumb`, { headers: { cookie, ...(held ? { "If-None-Match": held } : {}) } });
      return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
    };
    const bytesOf = (url) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    const ann = await sessionFor("/api/register", "Ann", site.at);
    const annPhoto = jpegOf(40, 0xa1);
    const id = (await holding(ann.cookie, site.at)("POST", "/api/meals", meal({ thumb: annPhoto }))).body.id;

    const first = await thumb(ann.cookie, id);
    assert.equal(first.status, 200);
    assert.deepEqual(first.bytes, bytesOf(annPhoto));
    assert.equal(first.headers.get("cache-control"), "private, no-cache");
    assert.equal(first.headers.get("content-type"), "image/jpeg");
    assert.equal(first.headers.get("x-content-type-options"), "nosniff");
    const etag = first.headers.get("etag");
    assert.match(etag, /^"[A-Za-z0-9_-]{16}"$/, "a strong tag: the photo's tag, from a hash of its bytes");
    // The same photo: 304 and no body, however the tag is written back.
    for (const held of [etag, `W/${etag}`, `"something-else", ${etag}`]) {
      const again = await thumb(ann.cookie, id, held);
      assert.deepEqual([again.status, again.bytes.length], [304, 0], held);
    }
    assert.equal((await thumb(ann.cookie, id, '"something-else"')).status, 200);

    // A new photo on the meal: the browser's old copy is not shown.
    const newer = jpegOf(40, 0xa2);
    await holding(ann.cookie, site.at)("PUT", `/api/meals/${id}`, meal({ thumb: newer }));
    const edited = await thumb(ann.cookie, id, etag);
    assert.equal(edited.status, 200);
    assert.deepEqual(edited.bytes, bytesOf(newer));
    const annTag = edited.headers.get("etag");
    assert.notEqual(annTag, etag);

    // Ann deletes her account. Ben, in the same browser, saves a meal that gets her meal's id.
    assert.equal((await hushed(() => holding(ann.cookie, site.at)("DELETE", "/api/me", { password: "longenough" }))).status, 200);
    const ben = await sessionFor("/api/register", "Ben", site.at);
    const benPhoto = jpegOf(40, 0xb1);
    const benMeal = (await holding(ben.cookie, site.at)("POST", "/api/meals", meal({ thumb: benPhoto }))).body.id;
    assert.equal(benMeal, id, "SQLite gave the meal id out again");
    const shown = await thumb(ben.cookie, benMeal, annTag);
    assert.equal(shown.status, 200, "the browser's copy of Ann's photo is not good for Ben's meal");
    assert.deepEqual(shown.bytes, bytesOf(benPhoto));

    // The same after deleting one meal: a new meal with the old id is a new photo.
    const benTag = shown.headers.get("etag");
    await holding(ben.cookie, site.at)("DELETE", `/api/meals/${benMeal}`);
    const benOther = jpegOf(40, 0xb2);
    assert.equal((await holding(ben.cookie, site.at)("POST", "/api/meals", meal({ thumb: benOther }))).body.id, benMeal);
    assert.deepEqual((await thumb(ben.cookie, benMeal, benTag)).bytes, bytesOf(benOther));
  } finally {
    site.close();
  }
});

test("every meal that has a photo comes with its photo's tag, which follows the photo's bytes", async () => {
  // Photos of 15 bytes and room for 50: three fit, and a bigger one later takes the oldest off.
  const site = await ownServer({ limits: { photoBytes: 50 } });
  try {
    const { cookie } = await sessionFor("/api/register", "Tagger", site.at);
    const me = holding(cookie, site.at);
    const bytesOf = (url) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    const red = jpegOf(15, 0xaa);
    const blue = jpegOf(15, 0xbb);
    const day = (d) => me("GET", `/api/days/${d}`).then((r) => r.body.meals);
    const recent = () => me("GET", "/api/meals/recent").then((r) => r.body.meals);
    const byId = (meals) => Object.fromEntries(meals.map((m) => [m.id, m]));

    const a = (await me("POST", "/api/meals", meal({ day: "2026-11-01", thumb: red }))).body.id;
    const b = (await me("POST", "/api/meals", meal({ day: "2026-11-02", thumb: red }))).body.id;
    const none = (await me("POST", "/api/meals", meal({ day: "2026-11-03" }))).body.id;
    const copy = (await me("POST", "/api/meals", meal({ day: "2026-11-03", thumb_from: a }))).body.id;
    const tags = byId([...(await day("2026-11-01")), ...(await day("2026-11-02")), ...(await day("2026-11-03"))]);
    // Today's answer and the recent meals' answer both carry it.
    for (const list of [Object.values(tags), await recent()]) {
      for (const m of list) {
        assert.equal(m.has_thumb, m.thumb_v !== null, `meal ${m.id}`);
        if (m.has_thumb) assert.equal(m.thumb_v, photoTag(bytesOf(red)), `meal ${m.id}: the tag of its photo's bytes`);
      }
    }
    assert.equal(tags[none].thumb_v, null, "no photo, no tag");
    assert.equal(tags[a].thumb_v, tags[b].thumb_v, "the same bytes, the same tag");
    assert.equal(tags[copy].thumb_v, tags[a].thumb_v, "a copied photo keeps its tag");

    // A new photo on an edit: a new tag, and the old address answers 404, never the new photo.
    await me("PUT", `/api/meals/${b}`, meal({ day: "2026-11-02", thumb: blue }));
    const edited = byId(await day("2026-11-02"))[b];
    assert.equal(edited.thumb_v, photoTag(bytesOf(blue)));
    const thumb = (id, v) => fetch(`${site.at}/api/meals/${id}/thumb${v === undefined ? "" : `?v=${v}`}`, { headers: { cookie } });
    assert.equal((await thumb(b, tags[b].thumb_v)).status, 404, "the old photo's address");
    const now = await thumb(b, edited.thumb_v);
    assert.equal(now.status, 200);
    assert.deepEqual(Buffer.from(await now.arrayBuffer()), bytesOf(blue));
    assert.equal(now.headers.get("cache-control"), "private, max-age=31536000, immutable", "an address that names one photo is kept");
    assert.equal(now.headers.get("etag"), `"${edited.thumb_v}"`);
    assert.equal((await thumb(b)).headers.get("cache-control"), "private, no-cache", "without the tag, asked about every time");
    assert.equal((await thumb(b, "x".repeat(16))).status, 404);

    // The photo taken off by hand, and by the photo limit (a bigger photo takes the oldest off).
    await me("PUT", `/api/meals/${copy}`, meal({ day: "2026-11-03", thumb: null }));
    assert.equal(byId(await day("2026-11-03"))[copy].thumb_v, null, "taken off by an edit");
    const bigger = await me("POST", "/api/meals", meal({ day: "2026-11-04", thumb: jpegOf(25, 0xcc) }));
    assert.equal(bigger.body.photos_removed, 1);
    assert.equal(byId(await day("2026-11-01"))[a].thumb_v, null, "taken off to make room");
    assert.equal((await thumb(a, tags[a].thumb_v)).status, 404);
    // Every meal's tag is its photo's, or none for none: the table and the photos agree.
    const rows = site.db.prepare("SELECT m.id, m.thumb, t.v FROM meals m LEFT JOIN photo_tags t ON t.meal_id = m.id").all();
    for (const r of rows) assert.equal(r.v, r.thumb?.length ? photoTag(r.thumb) : null, `meal ${r.id}`);

    // The tag is not exported: the JSON's meals carry the photo's file name, as before.
    const exported = await (await fetch(`${site.at}/api/export`, { headers: { cookie } })).json();
    assert.ok(exported.meals.length > 0);
    for (const m of exported.meals) {
      assert.equal("thumb_v" in m || "has_thumb" in m, false);
      assert.ok(m.photo === null || /^\d{4}-\d\d-\d\d-meal-\d+\.jpg$/.test(m.photo), m.photo);
    }
  } finally {
    site.close();
  }
});

test("a meal id given out again gets a new photo address, and the old address is a 404", async () => {
  const site = await ownServer();
  try {
    const ann = await sessionFor("/api/register", "Ann", site.at);
    const annMeal = (await holding(ann.cookie, site.at)("POST", "/api/meals", meal({ thumb: jpegOf(40, 0xa1) }))).body.id;
    const annTag = (await holding(ann.cookie, site.at)("GET", "/api/days/2026-11-29")).body.meals[0].thumb_v;
    assert.equal((await hushed(() => holding(ann.cookie, site.at)("DELETE", "/api/me", { password: "longenough" }))).status, 200);
    const ben = await sessionFor("/api/register", "Ben", site.at);
    const benPhoto = jpegOf(40, 0xb1);
    const benMeal = (await holding(ben.cookie, site.at)("POST", "/api/meals", meal({ thumb: benPhoto }))).body.id;
    assert.equal(benMeal, annMeal, "SQLite gave the meal id out again");
    const benTag = (await holding(ben.cookie, site.at)("GET", "/api/days/2026-11-29")).body.meals[0].thumb_v;
    assert.notEqual(benTag, annTag, "so the page builds a different address");
    const old = await fetch(`${site.at}/api/meals/${benMeal}/thumb?v=${annTag}`, { headers: { cookie: ben.cookie } });
    assert.equal(old.status, 404, "Ann's address never shows Ben's photo, nor Ben's Ann's");
  } finally {
    site.close();
  }
});

test("the API is never kept by a browser, the tagged photo is, and every sign-out and deletion empties the cache (#235)", async () => {
  const site = await ownServer();
  try {
    const call = (cookie, method, url, body) =>
      fetch(site.at + url, {
        method,
        headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    const ann = await sessionFor("/api/register", "Ann", site.at);
    const id = (await (await call(ann.cookie, "POST", "/api/meals", meal({ thumb: jpegOf(40, 0xa1) }))).json()).id;
    const tag = (await (await call(ann.cookie, "GET", "/api/days/2026-11-29")).json()).meals[0].thumb_v;

    // Signed in: every JSON answer, errors and 404s included, says no-store and does not empty anything.
    for (const [method, url] of [["GET", "/api/me"], ["GET", "/api/days/2026-11-29"], ["GET", "/api/meals/recent"], ["GET", "/api/nothing-here"]]) {
      const res = await call(ann.cookie, method, url);
      assert.equal(res.headers.get("cache-control"), "no-store", `${method} ${url}`);
      assert.equal(res.headers.get("clear-site-data"), null, `${method} ${url}`);
    }
    assert.equal((await call("", "GET", "/api/me")).headers.get("cache-control"), "no-store", "a 401");
    assert.equal((await call(ann.cookie, "GET", `/api/meals/${id}/thumb?v=${"x".repeat(16)}`)).headers.get("cache-control"), "no-store", "a photo's 404");
    // The photo with its tag keeps its year; the page and the files are as before.
    const photo = await call(ann.cookie, "GET", `/api/meals/${id}/thumb?v=${tag}`);
    assert.equal(photo.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(photo.headers.get("clear-site-data"), null);
    assert.equal((await fetch(site.at + "/")).headers.get("clear-site-data"), null);

    // Each way out of this browser asks it to empty its cache.
    const out = await call(ann.cookie, "POST", "/api/logout");
    assert.equal(out.headers.get("clear-site-data"), '"cache"', "sign out");
    const bob = await sessionFor("/api/register", "Bob", site.at);
    const every = await call(bob.cookie, "POST", "/api/logout/all");
    assert.equal(every.status, 200);
    assert.equal(every.headers.get("clear-site-data"), '"cache"', "sign out everywhere");
    const cy = await sessionFor("/api/register", "Cy", site.at);
    const gone = await hushed(() => call(cy.cookie, "DELETE", "/api/me", { password: "longenough" }));
    assert.equal(gone.status, 200);
    assert.equal(gone.headers.get("clear-site-data"), '"cache"', "deleting the account");
    // A refused deletion leaves the person signed in, so their cache is not emptied.
    const di = await sessionFor("/api/register", "Di", site.at);
    const wrong = await hushed(() => call(di.cookie, "DELETE", "/api/me", { password: "not my password" }));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get("clear-site-data"), null);
  } finally {
    site.close();
  }
});

test("the page builds a photo's address in one place, and always with the photo's tag", () => {
  const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const uses = source.split(/\r?\n/).filter((line) => line.includes("/thumb"));
  assert.equal(uses.length, 1, uses.join("\n"));
  assert.match(uses[0], /^const thumbUrl = \(m\) => \(m\.thumb_v \? `\/api\/meals\/\$\{m\.id\}\/thumb\?v=\$\{encodeURIComponent\(m\.thumb_v\)\}` : null\);$/);
  assert.doesNotMatch(source, /has_thumb/, "the page goes by the tag, not has_thumb");
  // The two "already being prepared" messages are worded each for itself.
  assert.match(source, /data: "Your data is already being prepared\./);
  assert.match(source, /photos: "Your photos are already being prepared\./);
});

test("a failure to add to ai_spend is logged, and the call is still answered and recorded in ai_calls", async () => {
  const site = await ownServer();
  try {
    const { cookie, id } = await sessionFor("/api/register", "Spender", site.at);
    site.db.exec("CREATE TRIGGER spend_fails BEFORE INSERT ON ai_spend BEGIN SELECT RAISE(ABORT, 'the disk is full, say'); END");
    const said = [];
    const res = await hushed(async (lines) => {
      const r = await holding(cookie, site.at)("POST", "/api/analyze", { note: "toast" });
      said.push(...lines);
      return r;
    });
    assert.equal(res.status, 200);
    assert.ok(res.body.estimate.items.length > 0);
    assert.deepEqual(
      { ...site.db.prepare("SELECT model, input_tokens, output_tokens FROM ai_calls WHERE user_id = ?").get(id) },
      { model: "claude-sonnet-5-6", input_tokens: 2000, output_tokens: 500 },
    );
    assert.equal(site.db.prepare("SELECT COUNT(*) AS n FROM ai_spend").get().n, 0);
    assert.ok(said.some((l) => /^ai_spend: could not record estimate photo=false .*the disk is full, say/.test(l)), said.join("\n"));
  } finally {
    site.close();
  }
});

test("a write that arrives after its account was deleted is told to sign in; any other broken reference is still a server error", async () => {
  const site = await ownServer();
  try {
    const { cookie, id } = await sessionFor("/api/register", "Slow", site.at);
    const body = JSON.stringify(meal());
    // The sign-in check passes when the request starts; the body is still arriving when the
    // account is deleted, and the meal is written after.
    const res = await hushed(
      () =>
        new Promise((resolve, reject) => {
          const req = http.request(
            `${site.at}/api/meals`,
            { method: "POST", headers: { cookie, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
            (r) => {
              let text = "";
              r.on("data", (c) => (text += c));
              r.on("end", () => resolve({ status: r.statusCode, body: JSON.parse(text) }));
            },
          );
          req.on("error", reject);
          req.write(body.slice(0, 10));
          setTimeout(() => {
            site.db.prepare("DELETE FROM users WHERE id = ?").run(id);
            req.end(body.slice(10));
          }, 300);
        }),
    );
    assert.deepEqual(res, { status: 401, body: { error: "Please sign in." } });

    // A row with no owner while the person's own account is still there is a real fault.
    const other = await sessionFor("/api/register", "Steady", site.at);
    site.db.exec("CREATE TRIGGER orphan AFTER INSERT ON meals BEGIN INSERT INTO weights (user_id, day, weight_lb) VALUES (999999, '2026-01-01', 1); END");
    const broken = await hushed(() => holding(other.cookie, site.at)("POST", "/api/meals", meal()));
    assert.deepEqual([broken.status, broken.body], [500, { error: "Something went wrong on the server." }]);
  } finally {
    site.close();
  }
});

test("someone who is not signed in cannot delete anything", async () => {
  const res = await fetch(`${base}/api/me`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "longenough" }) });
  assert.equal(res.status, 401);
});

// ---------- data export (issue #32 finding 12) ----------

/** Signs a person up on the main server and returns their raw fetch, with their account id on it. */
async function exportPerson(name) {
  const phone = await signedUp(name);
  phone.id = db.prepare("SELECT id FROM users WHERE name = ?").get(name).id;
  return phone;
}

/** Reads a stored-only ZIP the way an unzip tool would: from the end record, to the directory, to each file. */
function readZip(bytes) {
  const buf = Buffer.from(bytes);
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50, "ends with the end-of-directory record");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  assert.equal(at + buf.readUInt32LE(end + 12), end, "the directory runs right up to the end record");
  const files = new Map();
  const meta = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    assert.equal(buf.readUInt16LE(at + 10), 0, "stored, not compressed");
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("latin1", at + 46, at + 46 + nameLength);
    assert.equal(buf.readUInt32LE(local), 0x04034b50);
    assert.equal(buf.readUInt32LE(local + 14), crc, "the local header agrees with the directory");
    assert.equal(buf.readUInt32LE(local + 22), size);
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(from, from + size);
    assert.equal(zlib.crc32(data), crc, `${name} matches its checksum`);
    files.set(name, Buffer.from(data));
    const extra = at + 46 + nameLength;
    assert.equal(buf.readUInt16LE(extra), 0x5455, "an extended timestamp");
    meta.set(name, { dosTime: buf.readUInt16LE(at + 12), dosDate: buf.readUInt16LE(at + 14), unix: buf.readUInt32LE(extra + 5) });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  assert.equal(at, end);
  files.meta = meta;
  return files;
}

// Two people with a meal or two, photos, a weigh-in, their own barcode, usage, a linked
// sign-in and a model comparison each, plus rows that belong to nobody: a half-made sign-up
// and a catalogue product. Every distinctive word starts ANN or BEN.
let exportSetupRun;
const exportSetup = () => (exportSetupRun ??= (async () => {
  const ann = await exportPerson("ExAnn");
  const ben = await exportPerson("ExBen");
  const add = async (phone, tag) => {
    const ids = [];
    for (const [i, day] of ["2026-11-03", "2026-11-04"].entries()) {
      const res = await phone("POST", "/api/meals", meal({
        day, title: `${tag} meal ${i}`, note: `${tag} note`, thumb: jpegOf(40 + i, tag === "ANN" ? 7 : 9),
        items: [
          { name: `${tag} rice`, portion: "1 cup (150 g)", grams: 150, calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 },
          { name: `${tag} beans`, portion: "", calories: 100, protein_g: 6, carbs_g: 18, fat_g: 1 },
        ],
      }));
      assert.equal(res.status, 201);
      ids.push((await res.json()).id);
    }
    await phone("PUT", "/api/weights/2026-11-03", { weight_lb: tag === "ANN" ? 180.5 : 222.2 });
    assert.equal((await phone("POST", "/api/special-dates", { name: `${tag} trip`, day: "2027-03-01", yearly: tag === "ANN" })).status, 201);
    const product = await phone("PUT", "/api/foods/barcode/036000291452", {
      name: `${tag} bar`, brand: `${tag} brand`, kcal_100g: 400, protein_100g: 10, carbs_100g: 50, fat_100g: 15, source: "label",
    });
    assert.equal(product.status, 200);
    db.prepare("INSERT INTO ai_calls (user_id, utc_day, model, input_tokens, output_tokens) VALUES (?, '2026-11-03', ?, 11, 22)").run(phone.id, `${tag}-model`);
    db.prepare("INSERT INTO identities (provider, subject, user_id, email) VALUES ('google', ?, ?, ?)").run(`${tag}-google-subject`, phone.id, `${tag.toLowerCase()}-secret@example.test`);
    const c = db.prepare("INSERT INTO comparisons (user_id, has_photo, note) VALUES (?, 1, ?)").run(phone.id, `${tag} comparison note`).lastInsertRowid;
    db.prepare("INSERT INTO comparison_results (comparison_id, model, ms, estimate) VALUES (?, ?, 5, ?)").run(c, `${tag}-cmp-model`, `{"title":"${tag} estimate"}`);
    return ids;
  };
  const annMeals = await add(ann, "ANN");
  await add(ben, "BEN");
  db.prepare("INSERT INTO pending_signups (token_hash, provider, subject, email, name, expires_at) VALUES ('pending-hash-xyz', 'google', 'pending-subject', 'pending@example.test', 'Pending', 9999999999)").run();
  db.prepare("INSERT INTO off_products (barcode, name, kcal_100g, protein_100g, carbs_100g, fat_100g) VALUES ('00000000000001', 'CATALOGUE thing', 1, 1, 1, 1)").run();
  db.prepare("INSERT INTO products (barcode, user_id, name, kcal_100g, protein_100g, carbs_100g, fat_100g, source) VALUES ('00000000000002', NULL, 'CATALOGUE usda', 1, 1, 1, 1, 'usda')").run();
  return { ann, ben, annMeals };
})());

test("an export needs a signed-in person", async () => {
  assert.equal((await fetch(`${base}/api/export`)).status, 401);
  assert.equal((await fetch(`${base}/api/export/photos`)).status, 401);
});

test("an export holds all of a person's own rows and nothing of anyone else's", async () => {
  const { ann, annMeals } = await exportSetup();
  const res = await ann("GET", "/api/export");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /^attachment; filename="snapandlog-export-\d{4}-\d\d-\d\d\.json"$/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-type"), /^application\/json/);
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const raw = await res.text();
  const x = JSON.parse(raw);

  assert.equal(x.format, "snapandlog-export");
  assert.equal(x.format_version, 1);
  assert.ok(!Number.isNaN(Date.parse(x.exported_at)));
  assert.equal(x.account.name, "ExAnn");
  assert.equal(x.account.has_password, true);
  assert.equal(x.account.role, "user");
  assert.deepEqual(x.sign_ins.map((s) => [s.provider, s.email]), [["google", "ann-secret@example.test"]]);
  assert.deepEqual(x.weigh_ins, [{ day: "2026-11-03", weight_lb: 180.5 }]);
  assert.deepEqual(x.special_dates, [{ name: "ANN trip", day: "2027-03-01", every_year: true }]);
  assert.deepEqual(x.products.map((p) => [p.barcode, p.name, p.brand, p.kcal_100g, p.source]), [["00036000291452", "ANN bar", "ANN brand", 400, "label"]]);
  assert.deepEqual(x.ai_calls.map((c) => [c.day, c.model, c.input_tokens, c.output_tokens, c.extra_call]), [["2026-11-03", "ANN-model", 11, 22, false]]);
  assert.deepEqual(x.comparisons.map((c) => c.note), ["ANN comparison note"]);
  assert.deepEqual(x.comparison_results.map((r) => [r.model, r.estimate]), [["ANN-cmp-model", '{"title":"ANN estimate"}']]);
  assert.deepEqual(x.meals.map((m) => [m.id, m.day, m.title, m.note, m.source, m.photo]), [
    [annMeals[0], "2026-11-03", "ANN meal 0", "ANN note", "photo", `2026-11-03-meal-${annMeals[0]}.jpg`],
    [annMeals[1], "2026-11-04", "ANN meal 1", "ANN note", "photo", `2026-11-04-meal-${annMeals[1]}.jpg`],
  ]);
  assert.deepEqual(x.meals[0].foods, [
    { name: "ANN rice", portion: "1 cup (150 g)", grams: 150, calories: 205, protein_g: 4, carbs_g: 45, fat_g: 0.5 },
    { name: "ANN beans", portion: "", grams: null, calories: 100, protein_g: 6, carbs_g: 18, fat_g: 1 },
  ]);

  // Nothing of Ben's, of the catalogue, of a half-made sign-up, or of anyone's login.
  for (const other of ["BEN", "ExBen", "CATALOGUE", "pending", "Pending", "222.2"]) assert.ok(!raw.includes(other), `no ${other}`);
  const secrets = [
    db.prepare("SELECT pass_hash FROM users WHERE id = ?").get(ann.id).pass_hash,
    ...db.prepare("SELECT token_hash FROM sessions").all().map((r) => r.token_hash),
    "pass_hash", "token_hash", "ANN-google-subject",
  ];
  for (const secret of secrets) assert.ok(!raw.includes(secret), `no ${secret.slice(0, 12)}`);
});

test("every column of users is exported, or left out on purpose", async () => {
  // A column added to users later is not exported until someone has decided it is the person's own.
  const { ann } = await exportSetup();
  const account = JSON.parse(await (await ann("GET", "/api/export")).text()).account;
  const leftOut = ["pass_hash"];
  for (const { name } of db.prepare("PRAGMA table_info(users)").all()) {
    assert.ok(name in account || leftOut.includes(name), `users.${name} is neither exported nor left out on purpose`);
  }
  assert.ok(!("pass_hash" in account));
});

test("an account with nothing in it exports valid JSON and an empty ZIP", async () => {
  const cat = await exportPerson("ExCat");
  const x = JSON.parse(await (await cat("GET", "/api/export")).text());
  for (const key of ["sign_ins", "weigh_ins", "special_dates", "products", "label_reports", "serving_guesses", "ai_calls", "comparisons", "comparison_results", "feedback", "food_lookups", "meals"]) {
    assert.deepEqual(x[key], [], key);
  }
  assert.equal(x.account.name, "ExCat");
  const zip = await cat("GET", "/api/export/photos");
  assert.equal(zip.status, 200);
  assert.equal(readZip(await zip.arrayBuffer()).size, 0);
});

test("the photos download holds exactly this person's photos, byte for byte", async () => {
  const { ann, ben, annMeals } = await exportSetup();
  const res = await ann("GET", "/api/export/photos");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /^attachment; filename="snapandlog-photos-\d{4}-\d\d-\d\d\.zip"$/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  const files = readZip(await res.arrayBuffer());
  assert.deepEqual([...files.keys()], [`2026-11-03-meal-${annMeals[0]}.jpg`, `2026-11-04-meal-${annMeals[1]}.jpg`]);
  for (const id of annMeals) {
    const { day, thumb } = db.prepare("SELECT day, thumb FROM meals WHERE id = ?").get(id);
    assert.ok(files.get(`${day}-meal-${id}.jpg`).equals(Buffer.from(thumb)));
  }
  assert.ok([...files.values()].every((b) => b[3] === 7), "all Ann's own bytes (fill 7), none of Ben's (fill 9)");
  assert.equal(readZip(await (await ben("GET", "/api/export/photos")).arrayBuffer()).size, 2, "Ben gets his own two");
});

test("a meal without a photo is in the data and not in the ZIP; HEAD does no work", async () => {
  const dan = await exportPerson("ExDan");
  await dan("POST", "/api/meals", meal({ title: "plain", thumb: null }));
  const x = JSON.parse(await (await dan("GET", "/api/export")).text());
  assert.equal(x.meals[0].photo, null);
  assert.equal(readZip(await (await dan("GET", "/api/export/photos")).arrayBuffer()).size, 0);
  const head = await dan("HEAD", "/api/export");
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("only one export of each kind runs at a time per person, however the first ends", async () => {
  const eve = await exportPerson("ExEve");
  const fay = await exportPerson("ExFay");
  // 150 photos of 200 KB: far more than the sockets can hold, so the server waits for the reader.
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000, 5)]);
  const insert = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-11-05', 'big', 'photo', ?)");
  for (let i = 0; i < 150; i++) insert.run(eve.id, jpeg);

  const first = await eve("GET", "/api/export/photos");
  assert.equal(first.status, 200);
  const second = await eve("GET", "/api/export/photos");
  assert.equal(second.status, 429);
  assert.equal((await second.json()).error, "Your photos are already being prepared. Wait for that download to finish.");
  // Another kind, and another person, are not held up.
  const otherKind = await eve("GET", "/api/export");
  assert.equal(otherKind.status, 200);
  await otherKind.arrayBuffer();
  assert.equal((await (await fay("GET", "/api/export/photos")).arrayBuffer()).byteLength, 22);

  // The first goes away without being read to the end: its place is given back.
  await first.body.cancel();
  let third;
  for (let tries = 0; tries < 50; tries++) {
    third = await eve("GET", "/api/export/photos");
    if (third.status === 200) break;
    await third.arrayBuffer();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(third.status, 200, "the place was given back once the first download was dropped");
  assert.equal(readZip(await third.arrayBuffer()).size, 150, "and a whole one can be read");
  // Once one has finished, the next works at once.
  const fourth = await eve("GET", "/api/export/photos");
  assert.equal(fourth.status, 200);
  await fourth.arrayBuffer();
});

test("photos too many for a plain ZIP are refused before anything is sent", async () => {
  const small = openDb(":memory:");
  const app = createApp({
    db: small, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", limits: { zip: { files: 1 } },
  });
  const s = await listenOn(app);
  try {
    const gus = client(`http://127.0.0.1:${s.address().port}`);
    await gus("POST", "/api/register", { name: "Gus", password: "longenough", familyCode: "pancakes", ...BOXES });
    await gus("POST", "/api/meals", meal({ thumb: PHOTO }));
    assert.equal((await gus("GET", "/api/export/photos")).status, 200);
    await gus("POST", "/api/meals", meal({ thumb: PHOTO }));
    const refused = await gus("GET", "/api/export/photos");
    assert.equal(refused.status, 413);
    assert.equal(refused.body.error, "There are too many photos for one download.");
  } finally {
    s.close();
  }
});

test("the settings screen asks first, then downloads, and shows what the server said", () => {
  const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  for (const url of ["/api/export", "/api/export/photos"]) assert.ok(source.includes(`startDownload("${url}"`), url);
  const start = source.match(/async function startDownload[\s\S]*?\r?\n}\r?\n/)[0];
  assert.match(start, /method: "HEAD"/, "a HEAD first");
  for (const status of ["401", "413", "429"]) assert.ok(start.includes(status), `${status} is handled`);
  assert.ok(start.indexOf("HEAD") < start.indexOf("link.click()"), "the download starts after the answer");
});

// ---------- the export, second round: held statements, mid-download edits, stalls, preflight ----------


/** A server of its own with its own database, for tests that change the export's settings. */
async function exportServer(limits) {
  const own = openDb(":memory:");
  const app = createApp({
    db: own, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode, readLabel: fakeLabelReader,
    familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, limits,
  });
  const listening = await listenOn(app);
  const root = `http://127.0.0.1:${listening.address().port}`;
  /** Signs a person up there. Returns a fetch with their session, and their id on it. */
  const person = async (name) => {
    const res = await fetch(`${root}/api/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const phone = (method, url, body) =>
      fetch(root + url, {
        method,
        headers: { cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    phone.id = own.prepare("SELECT id FROM users WHERE name = ?").get(name).id;
    phone.cookie = cookie;
    return phone;
  };
  return { db: own, root, person, close: () => listening.close() };
}

test("a download the client stops reading holds no open statement: the backup's VACUUM INTO and other writes still work", async () => {
  const ida = await exportPerson("ExIda");
  const jon = await exportPerson("ExJon");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000, 3)]);
  const insert = db.prepare("INSERT INTO meals (user_id, day, title, note, source, thumb) VALUES (?, '2026-11-05', 'big', ?, 'photo', ?)");
  for (let i = 0; i < 150; i++) insert.run(ida.id, "n".repeat(2000), jpeg);
  for (let i = 0; i < 4000; i++) insert.run(ida.id, "n".repeat(2000), null);
  const copy = path.join(os.tmpdir(), `snapandlog-vacuum-${process.pid}.db`);
  for (const url of ["/api/export/photos", "/api/export"]) {
    const res = await ida("GET", url);
    const reader = res.body.getReader();
    await reader.read(); // takes one piece and then stops reading, without closing
    // Still running, and stalled: the server holds this person's place.
    assert.equal((await ida("GET", url)).status, 429, `${url} is still under way`);
    try {
      fs.rmSync(copy, { force: true });
      db.prepare("VACUUM INTO ?").run(copy); // what the backup does, on the app's own connection
      assert.ok(fs.statSync(copy).size > 0, `${url}: the copy was made`);
    } finally {
      fs.rmSync(copy, { force: true });
    }
    assert.equal((await jon("PUT", "/api/weights/2026-11-06", { weight_lb: 150 })).status, 200, `${url}: another person can write`);
    await reader.cancel();
    for (let i = 0; i < 50 && (await ida("HEAD", url)).status === 429; i++) await new Promise((r) => setTimeout(r, 20));
  }
});

test("a client that takes nothing for the stall limit is cut off and its place given back", async () => {
  const s = await exportServer({ exportStallMs: 300 });
  try {
    const kim = await s.person("Kim");
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000, 3)]);
    const insert = s.db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-11-05', 'big', 'photo', ?)");
    for (let i = 0; i < 150; i++) insert.run(kim.id, jpeg);
    const res = await kim("GET", "/api/export/photos");
    const reader = res.body.getReader();
    await reader.read();
    assert.equal((await kim("GET", "/api/export/photos")).status, 429);
    // Not read for 300 ms: the server drops it, so the reader fails instead of waiting for ever.
    await new Promise((r) => setTimeout(r, 1000));
    await assert.rejects(
      async () => {
        for (;;) if ((await reader.read()).done) throw new Error("ended as if whole");
      },
      (err) => err.message !== "ended as if whole",
    );
    let next;
    for (let i = 0; i < 100; i++) {
      next = await kim("GET", "/api/export/photos");
      if (next.status === 200) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(next.status, 200, "the place was given back");
    await next.body.cancel();
  } finally {
    s.close();
  }
});

test("a download whose client leaves at once gives its place back, every time, on both routes", async () => {
  // A stall limit of a minute: nothing here may depend on it.
  const s = await exportServer({ exportStallMs: 60_000, photoDownloadsPerDay: 1000 });
  try {
    const quick = await s.person("Quick");
    // Enough meals that listing them for the photos gives the event loop back between pages.
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 7)]);
    const insert = s.db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-11-05', 'm', 'photo', ?)");
    s.db.exec("BEGIN");
    for (let i = 0; i < 2500; i++) insert.run(quick.id, jpeg);
    s.db.exec("COMMIT");
    const { port } = new URL(s.root);
    for (const url of ["/api/export", "/api/export/photos"]) {
      for (let i = 1; i <= 20; i++) {
        // The request is sent and the connection closed in the same instant.
        const socket = net.connect(Number(port), "127.0.0.1");
        await once(socket, "connect");
        socket.write(`GET ${url} HTTP/1.1\r\nHost: x\r\nCookie: ${quick.cookie}\r\n\r\n`);
        socket.destroy();
        let status;
        for (let t = 0; t < 100; t++) {
          status = (await quick("HEAD", url)).status;
          if (status === 200) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        assert.equal(status, 200, `${url}, try ${i}: the place came back`);
      }
    }
  } finally {
    s.close();
  }
});

test("the export's writer never waits for ever: not for a client already gone, nor for one that never answers", async () => {
  // Gone before the writer was made (its "close" has been and gone): nothing is written.
  const gone = Object.assign(new EventEmitter(), {
    destroyed: true,
    write: () => assert.fail("written to a response that was gone"),
    destroy() {},
  });
  assert.equal(await new Sink(gone, 50).write("x"), false);
  // Takes nothing, and its connection never says it closed: the stall limit ends the wait itself.
  const stalls = [];
  const silent = Object.assign(new EventEmitter(), {
    destroyed: false,
    write: () => false,
    destroy() {
      this.destroyed = true;
    },
  });
  const sink = new Sink(silent, 50, () => stalls.push("stalled"));
  const outcome = await Promise.race([sink.write("x"), new Promise((r) => setTimeout(() => r("still waiting"), 2000).unref())]);
  assert.equal(outcome, false);
  assert.deepEqual([stalls, silent.destroyed], [["stalled"], true]);
  assert.equal(await sink.write("y"), false, "and stays gone");
});

/** Six meals on six days with photos, for a person on a server `s`. Returns their ids, oldest day first. */
async function sixMeals(s, name) {
  const who = await s.person(name);
  const ids = [];
  for (let i = 1; i <= 6; i++) {
    const res = await who("POST", "/api/meals", meal({ day: `2026-03-0${i}`, title: `m${i}`, thumb: jpegOf(30 + i, i) }));
    ids.push((await res.json()).id);
  }
  return { who, ids };
}

test("a meal edited, moved or deleted during a download appears at most once and is never skipped", async () => {
  let doing = null;
  const s = await exportServer({ exportBatch: 2, exportHook: (n) => doing?.(n) });
  try {
    for (const kind of ["data", "photos"]) {
      const { who, ids } = await sixMeals(s, `Mover-${kind}`);
      const [m0, m1, m2, m3, m4, m5] = ids;
      // Before the second batch (meals 2 and 3 are not read yet; 0 and 1 already are):
      doing = async (n) => {
        if (n !== 1) return;
        await who("PUT", `/api/meals/${m0}`, meal({ day: "2026-12-31", title: "moved later" })); // already sent
        await who("PUT", `/api/meals/${m2}`, meal({ day: "2026-12-30", title: "moved later too" })); // not yet read
        await who("DELETE", `/api/meals/${m3}`);
        await who("PUT", `/api/meals/${m4}`, meal({ day: "2025-01-01", title: "moved earlier" })); // not yet read
      };
      let seen;
      if (kind === "data") {
        const x = JSON.parse(await (await who("GET", "/api/export")).text());
        seen = x.meals.map((m) => [m.id, m.day]);
      } else {
        const files = readZip(await (await who("GET", "/api/export/photos")).arrayBuffer());
        seen = [...files.keys()].map((name) => name.match(/^(.*)-meal-(\d+)\.jpg$/).slice(1).reverse().map((v, i) => (i ? v : Number(v))));
      }
      doing = null;
      // Day then id as of when the download began; each meal once, in the state it was read in.
      assert.deepEqual(seen, [
        [m0, "2026-03-01"],
        [m1, "2026-03-02"],
        [m2, "2026-12-30"],
        [m4, "2025-01-01"],
        [m5, "2026-03-06"],
      ], kind);
    }
  } finally {
    s.close();
  }
});

test("an account deleted during a download ends it cleanly, with valid JSON or a valid ZIP", async () => {
  let doing = null;
  const s = await exportServer({ exportBatch: 2, exportHook: (n) => doing?.(n) });
  try {
    const { who, ids } = await sixMeals(s, "Leaver");
    doing = async (n) => {
      if (n === 1) s.db.prepare("DELETE FROM users WHERE id = ?").run(who.id);
    };
    const json = JSON.parse(await (await who("GET", "/api/export")).text());
    assert.deepEqual(json.meals.map((m) => m.id), ids.slice(0, 2), "what was read before; the rest is empty");
    assert.equal(json.account.name, "Leaver");
    // The photos: the person is gone before the second batch, so the archive holds the first.
    const again = await sixMeals(s, "Leaver2");
    doing = async (n) => {
      if (n === 1) s.db.prepare("DELETE FROM users WHERE id = ?").run(again.who.id);
    };
    const files = readZip(await (await again.who("GET", "/api/export/photos")).arrayBuffer());
    assert.equal(files.size, 2);
    doing = null;
  } finally {
    s.close();
  }
});

test("an error before the first byte is an ordinary JSON error, not a download", async () => {
  let doing = null;
  const s = await exportServer({ exportHook: () => doing?.() });
  try {
    const lou = await s.person("Lou");
    await lou("POST", "/api/meals", meal({ thumb: PHOTO }));
    doing = () => {
      throw new Error("boom");
    };
    for (const url of ["/api/export", "/api/export/photos"]) {
      const res = await lou("GET", url);
      assert.equal(res.status, 500, url);
      assert.match(res.headers.get("content-type"), /^application\/json/, url);
      assert.equal(res.headers.get("content-disposition"), null, url);
      assert.deepEqual(await res.json(), { error: "Something went wrong on the server." });
    }
    doing = null;
    assert.equal((await lou("GET", "/api/export")).status, 200, "and the place was given back");
  } finally {
    s.close();
  }
});

test("a photo of no bytes is no photo, in the JSON and in the ZIP alike", async () => {
  const mia = await exportPerson("ExMia");
  db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-11-07', 'empty thumb', 'photo', X'')").run(mia.id);
  await mia("POST", "/api/meals", meal({ day: "2026-11-08", title: "real photo", thumb: jpegOf(40, 4) }));
  const x = JSON.parse(await (await mia("GET", "/api/export")).text());
  assert.deepEqual(x.meals.map((m) => [m.title, m.photo === null]), [["empty thumb", true], ["real photo", false]]);
  const files = readZip(await (await mia("GET", "/api/export/photos")).arrayBuffer());
  assert.deepEqual([...files.keys()], [x.meals[1].photo]);
});

test("ZIP times are the meal's UTC time, and an unreadable time does not fail the archive", async () => {
  const ned = await exportPerson("ExNed");
  const ok = (await (await ned("POST", "/api/meals", meal({ day: "2026-11-09", thumb: jpegOf(40, 5) }))).json()).id;
  const bad = (await (await ned("POST", "/api/meals", meal({ day: "2026-11-10", thumb: jpegOf(40, 6) }))).json()).id;
  db.prepare("UPDATE meals SET created_at = '2026-11-03 10:11:12' WHERE id = ?").run(ok);
  db.prepare("UPDATE meals SET created_at = 'not a time' WHERE id = ?").run(bad);
  const files = readZip(await (await ned("GET", "/api/export/photos")).arrayBuffer());
  const good = files.meta.get(`2026-11-09-meal-${ok}.jpg`);
  assert.equal(good.unix, Date.UTC(2026, 10, 3, 10, 11, 12) / 1000);
  assert.deepEqual([good.dosTime >> 11, (good.dosTime >> 5) & 63, (good.dosTime & 31) * 2], [10, 11, 12]);
  assert.deepEqual([(good.dosDate >> 9) + 1980, (good.dosDate >> 5) & 15, good.dosDate & 31], [2026, 11, 3]);
  const fallback = files.meta.get(`2026-11-10-meal-${bad}.jpg`);
  assert.deepEqual([fallback.unix, fallback.dosDate, fallback.dosTime], [315532800, 0x21, 0]);
});

test("a HEAD preflight says what a download would, without taking or holding the place", async () => {
  const ora = await exportPerson("ExOra");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200_000, 5)]);
  const insert = db.prepare("INSERT INTO meals (user_id, day, title, source, thumb) VALUES (?, '2026-11-05', 'big', 'photo', ?)");
  for (let i = 0; i < 150; i++) insert.run(ora.id, jpeg);
  for (const url of ["/api/export", "/api/export/photos"]) {
    for (let i = 0; i < 3; i++) assert.equal((await ora("HEAD", url)).status, 200, `${url}: a HEAD takes no place`);
  }
  const first = await ora("GET", "/api/export/photos");
  assert.equal(first.status, 200);
  const firstReader = first.body.getReader();
  await firstReader.read();
  assert.equal((await ora("HEAD", "/api/export/photos")).status, 429, "reports a download under way");
  assert.equal((await ora("HEAD", "/api/export")).status, 200, "the other kind is free");
  await firstReader.cancel();
  assert.equal((await fetch(`${base}/api/export`, { method: "HEAD" })).status, 401);

  const s = await exportServer({ zip: { files: 1 } });
  try {
    const pat = await s.person("Pat");
    for (let i = 0; i < 2; i++) await pat("POST", "/api/meals", meal({ thumb: PHOTO }));
    assert.equal((await pat("HEAD", "/api/export/photos")).status, 413);
    assert.equal((await pat("HEAD", "/api/export")).status, 200);
  } finally {
    s.close();
  }
});

test("no export statement is left open between batches", () => {
  const source = fs.readFileSync(new URL("../server/export.js", import.meta.url), "utf8");
  assert.doesNotMatch(source.replace(/\/\/.*$/gm, ""), /\.iterate\(/, "reads are .all() in batches");
});

// ---------- leftovers from account deletion and the export (issue #113) ----------

/** Sends `body` slowly and deletes the account while it is still arriving: the sign-in check passed at the start. */
async function lateBody(site, cookie, id, method, url, body) {
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${site.at}${url}`,
      { method, headers: { cookie, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) } },
      (r) => {
        let got = "";
        r.on("data", (c) => (got += c));
        r.on("end", () => resolve({ status: r.statusCode, body: JSON.parse(got) }));
      },
    );
    req.on("error", reject);
    req.write(text.slice(0, 3));
    setTimeout(() => {
      site.db.prepare("DELETE FROM users WHERE id = ?").run(id);
      req.end(text.slice(3));
    }, 100);
  });
}

test("a goal, plan, waist, shirt or special date change that arrives after the account was deleted is told to sign in", async () => {
  const site = await ownServer();
  try {
    const routes = [
      ["PUT", "/api/me", { calorie_goal: 2000 }],
      ["PUT", "/api/protein-goal", { protein_goal_g: 150 }], // issue #85
      ["PUT", "/api/plan", samPlan()],
      ["DELETE", "/api/plan", { padding: "xxxxxxxxxx" }],
      ["PUT", "/api/waist", { waist_in: 34, weight_lb: 200 }],
      ["DELETE", "/api/waist", { padding: "xxxxxxxxxx" }],
      ["PUT", "/api/shirt", { size: "XL", weight_lb: 200 }],
      ["DELETE", "/api/shirt", { padding: "xxxxxxxxxx" }],
      ["POST", "/api/special-dates", { name: "Late trip", day: "2027-06-01" }], // issue #109
      ["PUT", "/api/special-dates/1", { name: "Late trip", day: "2027-06-01" }],
      ["DELETE", "/api/special-dates/1", { padding: "xxxxxxxxxx" }],
    ];
    for (const [method, url, body] of routes) {
      const { cookie, id } = await sessionFor("/api/register", `Late${routes.findIndex((r) => r[1] === url && r[0] === method)}`, site.at);
      const res = await lateBody(site, cookie, id, method, url, body);
      assert.deepEqual(res, { status: 401, body: { error: "Please sign in." } }, `${method} ${url}`);
    }
    // A person who is still there is unaffected, and a change to an unchanged value still answers 200.
    const { cookie } = await sessionFor("/api/register", "Still", site.at);
    const phone = holding(cookie, site.at);
    assert.equal((await phone("PUT", "/api/me", { calorie_goal: 2000 })).status, 200);
    assert.equal((await phone("PUT", "/api/me", { calorie_goal: 2000 })).status, 200);
    assert.equal((await phone("DELETE", "/api/waist")).status, 200);
  } finally {
    site.close();
  }
});

test("a malformed percent-encoding in an address is a 400 on any route, and the error text is not sent", async () => {
  const { cookie } = await sessionFor("/api/register", "Percent");
  const phone = holding(cookie);
  for (const [method, url] of [
    ["GET", "/api/meals/%ZZ/thumb"],
    ["GET", "/api/days/%E0%A4%A"],
    ["DELETE", "/api/weights/%"],
    ["PUT", "/api/meals/%ZZ"],
  ]) {
    const res = await phone(method, url, method === "PUT" ? meal() : undefined);
    assert.deepEqual([res.status, res.body], [400, { error: "Bad request." }], `${method} ${url}`);
  }
  // Not signed in, a page address and an unknown one: the same answer, never a 500.
  for (const url of ["/api/meals/%ZZ/thumb", "/%ZZ", "/auth/%ZZ"]) {
    const res = await fetch(base + url);
    assert.ok(res.status < 500, `${url}: ${res.status}`);
    assert.doesNotMatch(await res.text(), /URIError|decode/);
  }
});

test("an integer too big for a number in a person's rows does not fail their export", async () => {
  const s = await exportServer();
  try {
    const pat = await s.person("Pat");
    const mealId = (await (await pat("POST", "/api/meals", meal({ thumb: PHOTO }))).json()).id;
    // Written straight to the database: the app's own limits could never save these.
    s.db.prepare("INSERT INTO ai_calls (user_id, utc_day, model, input_tokens, output_tokens) VALUES (?, '2026-12-01', 'm', 9007199254740993, 7)").run(pat.id);
    s.db.prepare("INSERT INTO weights (user_id, day, weight_lb) VALUES (?, '2026-12-01', 180)").run(pat.id);
    const res = await pat("GET", "/api/export");
    assert.equal(res.status, 200);
    const data = JSON.parse(await res.text());
    assert.equal(data.ai_calls[0].input_tokens, "9007199254740993");
    assert.equal(data.ai_calls[0].output_tokens, 7, "an ordinary integer stays a number");
    assert.equal(data.meals[0].id, mealId);
    assert.equal(data.weigh_ins.length, 1);
    assert.equal((await pat("GET", "/api/export/photos")).status, 200);
  } finally {
    s.close();
  }
});

test("the export's stall limit is for a slice, not a whole batch: a slow but steady client is not cut off", async () => {
  // A response that takes each write and says "drain" 30 ms later. A 256 KB write is four slices,
  // so 120 ms in all, against a stall limit of 100 ms: one wait for the whole batch would have
  // been cut off, and four waits of 30 ms are not.
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    got: 0,
    write(chunk) {
      this.got += chunk.length;
      setTimeout(() => this.emit("drain"), 30);
      return false;
    },
    destroy() {
      this.destroyed = true;
    },
  });
  const stalls = [];
  const sink = new Sink(res, 100, () => stalls.push("stalled"));
  assert.equal(await sink.write(Buffer.alloc(256 * 1024)), true);
  assert.equal(res.got, 256 * 1024);
  assert.deepEqual([stalls, res.destroyed], [[], false]);
  // A text piece is written whole in the order it came, multi-byte characters intact.
  const text = "é".repeat(100_000);
  const parts = [];
  const echo = Object.assign(new EventEmitter(), {
    destroyed: false,
    write(chunk) {
      parts.push(Buffer.from(chunk));
      setImmediate(() => this.emit("drain"));
      return false;
    },
  });
  assert.equal(await new Sink(echo, 1000).write(text), true);
  assert.equal(Buffer.concat(parts).toString(), text);
});
