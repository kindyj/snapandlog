// scripts/deploy.mjs run whole against a fake Azure: Kudu, Resource Manager and the site are one
// in-process `fetch`, the clock is virtual (a sleep moves it on at once), az hands out made-up
// tokens, and git is real, in a scratch repo whose history has a deleted file, a rename, a rename
// in letter case only, and a file deleted and added back. Nothing here talks to Azure.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { defaultCopiesDir, deploy, secureFolder } from "../scripts/deploy.mjs";
import { TIMING } from "../scripts/deploy-rules.mjs";

const SCM = "https://kudu.test";
const SITE = "https://site.test";
const ARM = "https://arm.test";
const BLOB = "https://blob.test";
const CONTAINER = `${BLOB}/backups`;
const MINUTE = 60_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-flow-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

// The origin, with three commits on main.
const origin = path.join(tmp, "origin.git");
const FIRST = {
  ".gitattributes": "server/version.txt export-subst\n",
  "server/version.txt": "$Format:%H$\n",
  "server/app.js": "v1\n",
  "package.json": "{}\n",
  "public/index.html": "<p>hi</p>\n",
  "public/Logo.png": "logo one\n",
  "public/old.txt": "old\n",
  "public/vendor/x.LICENSE": "The licence text, long enough for git to call a move a rename.\n".repeat(4),
  "public/again.txt": "again\n",
};
before(() => {
  const work = path.join(tmp, "work");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "init", "-q", "-b", "main", work);
  for (const [f, text] of Object.entries(FIRST)) write(work, f, text);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "one");
  // Two: delete a file, rename one, rename one in letter case only (and change it), delete another.
  git(work, "rm", "-q", "public/old.txt", "public/again.txt");
  git(work, "mv", "public/vendor/x.LICENSE", "public/vendor/x.LICENSE.txt");
  git(work, "mv", "public/Logo.png", "public/logo.png");
  write(work, "public/logo.png", "logo two, quite different\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "two");
  // Three: the deleted file comes back.
  write(work, "public/again.txt", "again, back\n");
  write(work, "server/app.js", "v3\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "three");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main");
});

let n = 0;
/** A fresh clone of the origin, as a person would deploy from. */
function clone() {
  const dir = path.join(tmp, `clone-${++n}`);
  git(tmp, "clone", "-q", origin, dir);
  return dir;
}

function sqliteBytes() {
  const file = path.join(tmp, `db-${++n}.db`);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO users (name) VALUES ('x');");
  db.close();
  return fs.readFileSync(file);
}

/**
 * A download whose body a test can stop in the middle of (#186, #197), on the app's backup and on
 * --byte-copy alike. The body comes in two halves, and the hooks run from pull(), that is when the
 * reader asks for more, so a stop they cause lands while the download is running (not while the
 * fake builds its response). opts.midDownload(w): runs when the reader asks for the second half;
 * opts.afterLastChunk(w): runs when it asks again, after the last half and before the body ends;
 * opts.neverEnds: the body then never ends. w.bodyEnded is set once the body has ended.
 */
function chunkedBody(bytes, opts, w, t, type) {
  if (!opts.midDownload && !opts.afterLastChunk) return null;
  const half = Math.floor(bytes.length / 2);
  let step = 0;
  const body = new ReadableStream({
    async pull(c) {
      step++;
      if (step === 1) {
        c.enqueue(new Uint8Array(bytes.subarray(0, half)));
      } else if (step === 2) {
        if (opts.midDownload) await opts.midDownload(w);
        c.enqueue(new Uint8Array(bytes.subarray(half)));
      } else {
        if (opts.afterLastChunk) await opts.afterLastChunk(w);
        if (opts.neverEnds) return new Promise(() => {});
        c.close();
        w.bodyEnded = true;
      }
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": type, date: new Date(t).toUTCString() } });
}

// What reading a body throws: past the request's time limit, and (as Node 22.23.5 gives it) when
// the connection drops.
const timedOut = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
const droppedConnection = () => new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });

const iso = (ms) => new Date(ms).toISOString().replace("Z", "0000Z"); // Kudu writes seven fraction digits

/**
 * The fake Azure. Kudu takes a zip as the live one did on 2026-12-02 (#160): at once a temporary
 * record ("temp-…", status 0, "Receiving changes.", deployer N/A, is_temp), then, 5 seconds later,
 * the build's own record (deployer OneDeploy, its own id and received time); the temporary record
 * goes when the build ends (or, for a build cut off, 30 s in). builds(k) says what the k-th zip
 * Kudu takes does: { ms, outcome, restartAfter }, ms counted from the build record.
 * Outcomes:
 *   ok: builds in ms; fail: fails at ms;
 *   hang: the log stops at 20 s and the record stays open for ever, holding nothing (Kudu
 *     restarted under it, as on 2026-12-01);
 *   vanish: the log stops at 20 s and the record goes at 30 s;
 *   vanishDone: builds in ms and the app restarts on it, but the record goes at 30 s, before
 *     anyone sees it end;
 *   stall: the log stops at 20 s, the record stays open, and Kudu holds it;
 *   quiet: the log is silent from 20 s until it builds at ms (Kudu holds it);
 *   endless: logs for ever.
 * restartAfter is how long after a good build the app starts on it (Infinity: never); then
 * /api/version names the commit. opts.crashFrom starts a crash loop (the app restarts every 90 s
 * and / answers 503) that only a good build's start ends.
 */
function world(dir, opts = {}) {
  let t = Date.parse("2026-12-02T12:00:00Z");
  const head = git(dir, "rev-parse", "HEAD").trim();
  const tree = git(dir, "ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean);
  const host = new Map(Object.keys(FIRST).map((f) => [f, "deployed long ago"]));
  for (const f of ["hostingstart.html", "oryx-manifest.toml", "node_modules.tar.zst", ".ostype"]) host.set(f, "azure");
  const w = {
    now: () => t,
    head,
    state: "Running",
    lastModified: "2026-12-02T09:00:00.123",
    events: [],
    records: [{ id: "old", status: 4, complete: true, status_text: "", received_time: iso(t - 3 * 60 * MINUTE), end_time: iso(t - 3 * 60 * MINUTE + 40_000) }],
    builds: new Map(),
    host,
    marker: t - 2 * 60 * MINUTE,
    running: opts.running, // undefined: the old app has no /api/version
    siteDown: false,
    crashFrom: opts.crashFrom === undefined ? undefined : t + opts.crashFrom,
    db: opts.db ?? sqliteBytes(),
    dbMtime: "2026-12-02T11:00:00.0000000+00:00",
    taken: 0,
    posts: [],
    deletes: [],
    requests: [],
    violations: [],
    lockAtPost: [],
    checksums: [],
    copies: path.join(tmp, `copies-${++n}`),
    // The backups container, and the app's folder of backup requests (#129).
    blobs: new Map([["calories-2026-12-02T10-06-38Z.db", Buffer.from("an older backup")]]),
    takesRequests: opts.takesRequests ?? true,
    asks: new Map(), // name in data/backup-requests -> { text, at }
    hexes: 0,
  };
  const plan = opts.builds ?? (() => ({ ms: 60_000, outcome: "ok" }));
  const kuduLock = opts.kuduLock ?? true;
  const short = head.slice(0, 7);

  // Timers on the virtual clock (io.every): as the clock moves, each fires at every time it was
  // due, in order, with the clock set to that time.
  const timers = new Set();
  function advance(to) {
    for (;;) {
      let next = null;
      for (const x of timers) if (x.due <= to && (!next || x.due < next.due)) next = x;
      if (!next) break;
      t = Math.max(t, next.due);
      next.due += next.ms;
      next.fn();
    }
    t = Math.max(t, to);
  }
  w.timers = timers;
  w.advance = advance;

  const finishing = ["ok", "fail", "failStuck", "quiet", "vanishDone", "replaced", "relist", "replacedDone"];
  const holds = (b) => !b.done && ["stall", "endless", ...finishing].includes(b.outcome);
  const drop = (rec) => (w.records = w.records.filter((r) => r !== rec));
  function tick() {
    for (const b of w.builds.values()) {
      // The build's own record appears a few seconds after the temporary one.
      if (!b.listed && t >= b.received) {
        b.listed = true;
        w.records.unshift(b.rec);
      }
      if (["vanish", "vanishDone", "hang", "relist"].includes(b.outcome) && t >= b.received + (b.vanishAt ?? 30_000)) drop(b.temp);
      if (["vanish", "vanishDone", "relist"].includes(b.outcome) && !b.relisted && t >= b.received + (b.vanishAt ?? 30_000)) drop(b.rec);
      // relist: the record goes at vanishAt and comes back at relistAt, still building.
      if (b.outcome === "relist" && !b.relisted && t >= b.received + b.relistAt) {
        b.relisted = true;
        w.records.unshift(b.rec);
      }
      // replaced: at 20 s the record goes and another, received 5 s after it, carries the build.
      if (b.outcome === "replaced" && !b.other && t >= b.received + 20_000) {
        b.other = { ...b.rec, id: `${b.rec.id}-b`, received_time: iso(b.received + 5000) };
        w.records = [b.other, ...w.records.filter((r) => r !== b.rec)];
      }
      // replacedDone: another record, received 3 s after ours, appears at 10 s and carries the
      // build to its end at ms; ours stays open until it goes at 25 s.
      if (b.outcome === "replacedDone" && !b.other && t >= b.received + 10_000) {
        b.other = { ...b.rec, id: `${b.rec.id}-b`, received_time: iso(b.received + 3000) };
        w.records.unshift(b.other);
      }
      if (b.outcome === "replacedDone" && t >= b.received + 25_000) drop(b.rec);
      // relay: every 30 s the record running goes and a new one, received that moment, runs on,
      // for ever. Only the watch's overall bound ends a watch of that.
      if (b.outcome === "relay" && t >= b.received + 30_000 * ((b.relays ?? 0) + 1)) {
        b.relays = (b.relays ?? 0) + 1;
        const at = b.received + 30_000 * b.relays;
        w.records = [{ ...b.rec, id: `${b.rec.id}-r${b.relays}`, received_time: iso(at) }, ...w.records.filter((r) => r.id !== (b.relays === 1 ? b.rec.id : `${b.rec.id}-r${b.relays - 1}`))];
      }
      const end = b.received + b.ms;
      if (b.done || t < end || !finishing.includes(b.outcome)) continue;
      b.done = true;
      drop(b.temp); // Kudu deletes its temporary record when the build ends
      for (const rec of b.outcome === "replacedDone" ? [b.other] : [b.rec, b.other].filter(Boolean)) {
        rec.complete = b.outcome !== "failStuck";
        rec.status = ["fail", "failStuck"].includes(b.outcome) ? 3 : 4;
        if (!opts.noEndTime) rec.end_time = iso(end);
      }
      if (["fail", "failStuck"].includes(b.outcome)) continue;
      for (const f of tree) {
        const same = [...w.host.keys()].find((k) => k.toLowerCase() === f.toLowerCase()); // the host ignores case
        w.host.set(same ?? f, "new");
      }
      if (w.siteDown) w.siteBrokenFrom = end;
      b.startsAt = end + (b.restartAfter ?? opts.restartAfter ?? 40_000);
    }
    for (const b of w.builds.values()) {
      if (b.startsAt !== undefined && t >= b.startsAt && !b.started) {
        b.started = true;
        w.marker = b.startsAt;
        w.running = short;
        w.crashFrom = undefined;
      }
    }
    // appStartsAt: the app starts on the new commit then, whatever Kudu's records show.
    if (w.oldRestartAt !== undefined && t >= w.oldRestartAt && !w.oldRestarted) {
      w.oldRestarted = true;
      w.marker = w.oldRestartAt;
    }
    if (w.appStartsAt !== undefined && t >= w.appStartsAt && w.running !== short) {
      w.marker = w.appStartsAt;
      w.running = short;
    }
    if (w.crashFrom !== undefined && t >= w.crashFrom) w.marker = w.crashFrom + Math.floor((t - w.crashFrom) / 90_000) * 90_000;
    // The app's side of a backup request (server/backup-requests.js): it takes a request
    // pickupAfter after it is made (it looks every 15 s), backs up for backupTakes, stores the blob
    // and writes its answer. backupAnswer(w, answer) may change the answer.
    for (const [name, ask] of [...w.asks]) {
      const id = name.replace(/\.(request|taken)$/, "");
      if (name.endsWith(".request") && !opts.neverPickup && t >= ask.at + (opts.pickupAfter ?? 15_000)) {
        w.asks.delete(name);
        // answersBetweenLooks: the app takes the request and answers it before the script looks
        // again, so the listing never shows it as taken.
        if (opts.answersBetweenLooks) w.asks.set(`${id}.json`, { text: "{}", at: t });
        else w.asks.set(`${id}.taken`, { text: "", at: t });
      } else if (name.endsWith(".taken") && !opts.neverAnswer && t >= ask.at + (opts.backupTakes ?? 10_000)) {
        const blob = `calories-${new Date(ask.at).toISOString().slice(0, 19).replaceAll(":", "-")}Z.db`;
        const bytes = opts.blobBytes ?? w.db;
        w.blobs.set(blob, bytes);
        w.backupsTaken = (w.backupsTaken ?? 0) + 1;
        const answer = { stored: true, name: blob, bytes: bytes.length };
        w.asks.delete(name);
        w.asks.set(`${id}.json`, { text: JSON.stringify(opts.backupAnswer ? opts.backupAnswer(w, answer) : answer), at: t });
      }
    }
  }
  function logOf(b) {
    const stops = { hang: 20_000, vanish: 20_000, stall: 20_000, endless: Infinity, quiet: 20_000 }[b.outcome] ?? b.ms;
    const lines = [];
    // logGaps: [from, until] after the build record in which the log writes nothing.
    const quietThen = (at) => (b.logGaps ?? []).some(([from, until]) => at - b.received >= from && at - b.received < until);
    for (let at = b.received; at <= Math.min(t, b.received + stops); at += 20_000) if (!quietThen(at)) lines.push({ log_time: iso(at), id: `d${at}`, message: "...", type: 0 });
    if (b.outcome === "quiet" && t >= b.received + b.ms) lines.push({ log_time: iso(b.received + b.ms), id: "end", message: "done", type: 0 });
    return lines;
  }
  const respond = (body, status = 200, type = "application/json") =>
    new Response(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: { "content-type": type, date: new Date(t).toUTCString() } });

  /** A 200 whose body fails with this error when it is read. */
  const broken = (error) => new Response(new ReadableStream({ pull: (c) => c.error(error) }), { status: 200, headers: { "content-type": "application/json", date: new Date(t).toUTCString() } });

  w.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    w.requests.push(`${method} ${url}`);
    // slow: [from, until, ms]: every answer from Kudu and Resource Manager takes ms in that window.
    // slowBlob: every answer from the storage account takes this long.
    const origin = new URL(url).origin;
    if (w.slow && (origin === SCM || origin === ARM) && t >= w.slow[0] && t < w.slow[1]) {
      advance(t + w.slow[2]);
      await new Promise(setImmediate);
    }
    // slowPublish: the zip's POST takes this long to be answered (an address with a query).
    if (opts.slowPublish && method === "POST" && new URL(url).pathname === "/api/publish") {
      advance(t + opts.slowPublish);
      await new Promise(setImmediate);
    }
    if (w.slowBlob && origin === BLOB) {
      advance(t + w.slowBlob);
      await new Promise(setImmediate);
    }
    // kuduHangs: [from, until] in which Kudu gives no answer at all (as on 2026-12-03, #245). The
    // script's own 30-second limit runs on the real clock, which the fake does not move, so the
    // fake ends the request itself, 30 s after it was asked, with the error that limit throws.
    // Requests asked at once all end 30 s on, as they would.
    if (w.kuduHangs && origin === SCM && t >= w.kuduHangs[0] && t < w.kuduHangs[1]) {
      const askedAt = t;
      await new Promise(setImmediate);
      advance(Math.max(t, askedAt + 30_000));
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    // kuduFetchError: a function making the error this machine's fetch throws for every request to
    // Kudu, as a fetch does when it never reaches the address (DNS, no route, TLS).
    // With kuduFetchErrorInWindow it is thrown only inside w.kuduFetchErrorIn = [from, until], set later.
    if (opts.kuduFetchError && origin === SCM && (!opts.kuduFetchErrorInWindow || (w.kuduFetchErrorIn && t >= w.kuduFetchErrorIn[0] && t < w.kuduFetchErrorIn[1]))) throw opts.kuduFetchError();
    // kudu502: [from, until] in which Kudu answers 502 to everything, not only to the deployments list.
    if (w.kudu502 && origin === SCM && t >= w.kudu502[0] && t < w.kudu502[1]) return respond("Bad Gateway", 502, "text/plain");
    tick();
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    const auth = init.headers?.authorization ?? "";
    if (u.origin === SITE) {
      if (auth) w.violations.push(`a token was sent to the site: ${url}`);
      opts.onSite?.(w);
      if (p === "/api/version") {
        if (w.running === short) w.firstNamed ??= w.requests.length - 1;
        return w.running === undefined ? respond("Not found", 404, "text/plain") : respond({ commit: w.running });
      }
      const down = (w.siteBrokenFrom !== undefined && t >= w.siteBrokenFrom) || (w.crashFrom !== undefined && t >= w.crashFrom);
      // blipIn: counting this request, the blipIn-th request for / answers 503 once.
      const blip = w.blipIn > 0 && --w.blipIn === 0;
      return respond("<p>", down || blip ? 503 : 200, "text/html");
    }
    if (u.origin === ARM) {
      if (!auth.includes("management.azure.com")) return respond("wrong token", 401);
      // cutArm: Resource Manager's answer about the app is a 200 whose connection drops.
      if (opts.cutArm && p.endsWith("/sites/snapandlog")) return broken(droppedConnection());
      if (p.endsWith("/sites/snapandlog")) {
        if (w.armFails) return respond("Bad Gateway", 502, "text/plain");
        return respond({ properties: { state: w.state, lastModifiedTimeUtc: w.lastModified, siteConfig: { appSettings: null } } });
      }
      if (p.endsWith("/eventtypes/management/values")) {
        const group = /resourceGroupName eq '([^']+)'/.exec(u.searchParams.get("$filter"))[1];
        return respond({ value: w.events.filter((e) => e.group === group).map((e) => ({ eventTimestamp: e.time, operationName: { value: e.operation }, status: { value: "Succeeded" }, resourceId: e.resourceId })) });
      }
      return respond("unknown", 404);
    }
    if (u.origin === BLOB) {
      // The storage account: this account may read and list, and nothing else (#143).
      if (!auth.includes("storage.azure.com")) {
        if (auth) w.violations.push(`a token for another audience was sent to the storage account: ${url}`);
        return respond("wrong token", 401);
      }
      if (!init.headers?.["x-ms-version"]) return respond("<Error><Code>InvalidHeaderValue</Code></Error>", 400, "application/xml");
      if (!["GET", "HEAD"].includes(method)) {
        w.violations.push(`${method} sent to the backups container`);
        return respond("<Error><Code>AuthorizationPermissionMismatch</Code></Error>", 403, "application/xml");
      }
      if (w.storageDown) return respond("<Error><Code>AuthorizationPermissionMismatch</Code><Message>no</Message></Error>", 403, "application/xml");
      if (p === "/backups" && u.searchParams.get("comp") === "list") {
        const prefix = u.searchParams.get("prefix") ?? "";
        const rows = [...w.blobs].filter(([name]) => name.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
        const xml = `<?xml version="1.0" encoding="utf-8"?><EnumerationResults ContainerName="backups"><Blobs>${rows
          .map(([name, bytes]) => `<Blob><Name>${name}</Name><Properties><Content-Length>${bytes.length}</Content-Length></Properties></Blob>`)
          .join("")}</Blobs><NextMarker /></EnumerationResults>`;
        return respond(xml, 200, "application/xml");
      }
      const blob = w.blobs.get(p.replace(/^\/backups\//, ""));
      if (!p.startsWith("/backups/") || !blob) return respond("<Error><Code>BlobNotFound</Code></Error>", 404, "application/xml");
      if (method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(blob.length), date: new Date(t).toUTCString() } });
      w.blobReads = (w.blobReads ?? 0) + 1;
      opts.onDownload?.(w);
      const chunked = chunkedBody(blob, opts, w, t, "application/vnd.sqlite3");
      if (chunked) return chunked;
      // downloadExtra: the download carries this many bytes more than the blob has (a wrong body).
      return respond(new Uint8Array(opts.downloadExtra ? Buffer.concat([blob, Buffer.alloc(opts.downloadExtra)]) : blob), 200, "application/vnd.sqlite3");
    }
    if (u.origin !== SCM) {
      if (auth) w.violations.push(`a token was sent to ${u.origin}`);
      return respond("elsewhere", 404);
    }
    if (!auth.includes("appservice.azure.com")) return respond("wrong token", 401);
    if (p === "/api/deployments") {
      if (w.emptyAt !== undefined && t >= w.emptyAt && !w.emptied) {
        w.emptied = true;
        return respond([]);
      }
      // glitches: from glitchAt, each list read takes the next of these answers instead.
      if (w.glitches?.length && t >= w.glitchAt) {
        const g = w.glitches.shift();
        return g === "empty" ? respond([]) : respond("Bad Gateway", 502, "text/plain");
      }
      // kuduDown: [from, until] in which the list answers 502, or opts.kuduDownStatus.
      if (w.kuduDown && t >= w.kuduDown[0] && t < w.kuduDown[1]) return respond("Bad Gateway", opts.kuduDownStatus ?? 502, "text/plain");
      return respond(w.records);
    }
    const log = /^\/api\/deployments\/([^/]+)\/log(?:\/(.+))?$/.exec(p);
    if (log) {
      const b = w.builds.get(log[1]);
      if (!b) return respond("no such deployment", 404);
      if (log[2]) return respond(logOf(b));
      return respond([{ log_time: iso(b.received), id: "top", message: "Running oryx build...", type: 0, details_url: `${opts.detailsHost ?? SCM}/api/deployments/${log[1]}/log/top` }]);
    }
    if (p === "/api/publish" && method === "POST") {
      const k = w.posts.length + 1;
      w.posts.push(t);
      w.lockAtPost.push(fs.existsSync(path.join(dir, ".git", "snapandlog-deploy.lock")));
      w.checksums.push(init.headers["x-ms-artifact-checksum"] === createHash("sha256").update(init.body).digest("hex"));
      if (opts.answer?.(k)) return respond("no", opts.answer(k));
      if (kuduLock && [...w.builds.values()].some(holds)) return respond("Another deployment is in progress", 409);
      if ([...w.builds.values()].some(holds)) w.violations.push(`zip ${k} taken while a build ran`);
      const id = `build-${k}`;
      const b = { ...plan(++w.taken), received: t + (opts.buildRecordAfter ?? 5000) };
      b.temp = { id: `temp-${String(k).padStart(8, "0")}`, status: 0, complete: false, status_text: "Receiving changes.", deployer: "N/A", author: "N/A", is_temp: true, received_time: iso(t + 1000), end_time: null };
      b.rec = { id, status: 1, complete: false, status_text: "Running oryx build...", deployer: "OneDeploy", is_temp: false, received_time: iso(b.received), end_time: null };
      w.builds.set(id, b);
      w.records.unshift(b.temp);
      opts.onTaken?.(w, b);
      // As the live Kudu answered on 2026-12-02 08:09: a Location, and SCM-DEPLOYMENT-ID naming the
      // build's own record.
      const headers = { date: new Date(t).toUTCString(), location: opts.location ?? `${SCM}/api/deployments/latest?deployer=OneDeploy&time=x` };
      if (!opts.noTrackingId) headers["scm-deployment-id"] = opts.trackingId ?? id;
      return new Response("", { status: 202, headers });
    }
    if (p === "/api/vfs/data/") {
      opts.onListData?.(w);
      // dataListStatus(w): Kudu answers this read of data/ with this status, when it gives one.
      const listStatus = opts.dataListStatus?.(w);
      if (listStatus) return respond("no", listStatus, "text/plain");
      const folder = w.takesRequests ? [{ name: "backup-requests", size: 0, mtime: iso(t - 60 * MINUTE), mime: "inode/directory" }] : [];
      return respond([{ name: "calories.db", size: w.db.length, mtime: w.dbMtime, mime: "application/octet-stream" }, ...folder]);
    }
    if (p.startsWith("/api/vfs/data/backup-requests/")) {
      if (!w.takesRequests) return respond("not found", 404);
      const name = p.slice("/api/vfs/data/backup-requests/".length);
      // stalledListing: the folder's listing answers 200, and its body does not come within the limit.
      if (name === "" && method === "GET" && opts.stalledListing) return broken(timedOut());
      // cutListing: the folder's listing answers 200, and the connection drops before the body ends.
      if (name === "" && method === "GET" && opts.cutListing) return broken(droppedConnection());
      // htmlListing: the folder's listing answers 200 with a body that is not JSON.
      if (name === "" && method === "GET" && opts.htmlListing) return respond("<html>", 200, "text/html");
      if (name === "" && method === "GET") return respond([...w.asks].map(([n, a]) => ({ name: n, size: a.text.length, mtime: iso(a.at), mime: "application/octet-stream" })));
      if (method === "PUT") {
        // onPut(w): the PUT is in flight (Ctrl-C can come now). putLandsAfter: Kudu writes the file
        // only after that many real ms, and the answer is not given until then.
        opts.onPut?.(w);
        // putStatus: Kudu answers the request file's PUT with this status, and keeps nothing.
        // putHangs: it gives no answer within the script's 30-second limit.
        if (opts.putStatus) return respond("no", opts.putStatus, "text/plain");
        if (opts.putHangs) {
          advance(t + 30_000);
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        if (opts.putLandsAfter) await new Promise((r) => setTimeout(r, opts.putLandsAfter));
        w.asked = (w.asked ?? []).concat(name);
        w.asks.set(name, { text: String(init.body ?? ""), at: t });
        return respond("", 201);
      }
      if (method === "DELETE") {
        w.textAtDelete ??= w.out.join("\n");
        if (opts.deleteSlow) await new Promise((r) => setTimeout(r, opts.deleteSlow));
        // deleteAfterAnswer: answers 404 only once the main flow has seen the app's answer (and so has
        // set its request to null), whatever the machine's speed. Bounded at 2 s.
        if (opts.deleteAfterAnswer) {
          for (let i = 0; i < 400 && !w.out.some((l) => /The app stored/.test(l)); i++) await new Promise((r) => setTimeout(r, 5));
          return respond("", 404);
        }
        // deleteFails: "500" answers 500, "throw" has no answer at all (the request file stays).
        if (opts.deleteFails === "throw") throw new Error("connection reset");
        if (opts.deleteFails) return respond("no", 500);
        w.withdrawn = (w.withdrawn ?? []).concat(name);
        return respond("", w.asks.delete(name) ? 200 : 404);
      }
      // answerStatus(k): Kudu answers the k-th read of the app's answer file with this status.
      const refused = name.endsWith(".json") && opts.answerStatus?.((w.answerReads = (w.answerReads ?? 0) + 1));
      if (refused) return respond("no", refused, "text/plain");
      const ask = w.asks.get(name);
      // answerBody(): the read of the app's answer file answers 200, and its body fails with this.
      if (ask && name.endsWith(".json") && opts.answerBody) return broken(opts.answerBody());
      return ask ? respond(ask.text, 200, "application/json") : respond("not found", 404);
    }
    if (p === "/api/vfs/data/calories.db") {
      opts.onDownload?.(w);
      // dbStatus: Kudu answers the database file's read with this status.
      if (opts.dbStatus) return respond("no", opts.dbStatus, "text/plain");
      const chunked = chunkedBody(w.db, opts, w, t, "application/octet-stream");
      if (chunked) return chunked;
      return respond(new Uint8Array(w.db), 200, "application/octet-stream");
    }
    if (p.startsWith("/api/vfs/site/wwwroot/")) {
      const rel = p.slice("/api/vfs/site/wwwroot/".length);
      if (method === "DELETE") {
        w.deletes.push(rel);
        const same = [...w.host.keys()].find((k) => k.toLowerCase() === rel.toLowerCase());
        if (same) w.host.delete(same);
        return respond("", same ? 200 : 404);
      }
      if (method !== "GET") return respond("no", 405);
      const children = new Map();
      for (const f of w.host.keys()) {
        if (!f.toLowerCase().startsWith(rel.toLowerCase())) continue;
        const [first, ...more] = f.slice(rel.length).split("/");
        children.set(first, more.length > 0);
      }
      const list = [...children].map(([name, isDir]) => ({ name, size: 1, mtime: iso(t - 60 * MINUTE), mime: isDir ? "inode/directory" : "text/plain" }));
      if (rel === "") list.push({ name: "node_modules", size: 0, mtime: new Date(w.marker).toISOString(), mime: "inode/directory" });
      return respond(list);
    }
    return respond(`unknown ${method} ${p}`, 404);
  };

  w.io = (overrides = {}) => ({
    root: dir,
    endpoints: { scm: SCM, site: SITE, arm: ARM, backups: CONTAINER },
    randomHex: () => (++w.hexes).toString(16).padStart(8, "0"),
    timing: TIMING,
    pollMs: 10_000,
    copiesDir: w.copies,
    say: (line) => {
      w.out.push(line);
      w.said.push({ at: t, line });
      opts.onSay?.(w, line);
    },
    now: () => t,
    sleep: async (ms) => {
      // No run takes three hours: past that, a watch or a wait has no end, and the run fails here
      // rather than hang the suite.
      if (t - T0 > 3 * 60 * MINUTE) throw new Error("The fake clock ran past 3 hours: a watch or a wait with no end.");
      advance(t + ms);
      await new Promise(setImmediate);
    },
    every: (ms, fn) => {
      const timer = { due: t + ms, ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    fetch: w.fetch,
    git: (args) => git(dir, ...args),
    az: async (args) => (args[1] === "get-access-token" ? `secret-token-for-${args[3]}-0123456789` : "sub"),
    pid: 4242,
    pidAlive: (pid) => (opts.alivePids ?? []).includes(pid),
    secureFolder,
    ...overrides,
  });
  w.out = [];
  w.said = [];
  return w;
}

async function run(opts = {}, argv = [], overrides = {}) {
  const dir = clone();
  const w = world(dir, opts);
  opts.before?.(dir, w);
  const code = await deploy(argv, w.io(overrides));
  // The heartbeat's timer was stopped when the run ended: two minutes more on the clock, and
  // nothing more is said (asked for by the review of #175).
  const saidWhenDone = w.out.length;
  w.advance(w.now() + 2 * MINUTE);
  assert.equal(w.out.length, saidWhenDone, `the heartbeat spoke after the run ended: ${w.out.at(-1)}`);
  assert.equal(w.timers.size, 0, "a timer was left running");
  const text = w.out.join("\n");
  // The copy's heartbeat ends with the copy: step 3's wait is not "still waiting for the copy".
  const zipAt = w.out.findIndex((l) => l.includes("3. The zip"));
  if (zipAt >= 0) assert.ok(!w.out.slice(zipAt).some((l) => l.includes("still waiting for the copy")), "the copy's heartbeat ran on into step 3");
  const from = w.said.findIndex((s) => s.line.includes("4. Deploying"));
  if (from >= 0) {
    for (let i = from + 1; i < w.said.length; i++) {
      const gap = w.said[i].at - w.said[i - 1].at;
      assert.ok(gap <= 70_000, `${Math.round(gap / 1000)} s of silence before: ${w.said[i].line}`);
    }
  }
  if (process.env.DEPLOY_FLOW_VERBOSE) console.log(`\n--- ${argv.join(" ")} (exit ${code})\n${text}`);
  assert.ok(!text.includes("secret-token"), "a token reached the output");
  // The script uses no SAS, and prints an address without its query: nothing like one is printed.
  assert.doesNotMatch(text, /[?&](sig|se|sp|sv|st|sr|skoid)=/, "something like a SAS reached the output");
  assert.deepEqual(w.violations, [], "two builds ran at once, or a token went astray");
  assert.ok(w.checksums.every(Boolean), "a zip was sent without its checksum");
  const kept = fs.existsSync(w.copies) ? fs.readdirSync(w.copies) : [];
  assert.deepEqual(kept.filter((f) => f.endsWith(".partial")), [], "an unfinished copy was left");
  assert.ok(!fs.existsSync(path.join(dir, ".git", "snapandlog-deploy.lock")) || opts.alivePids, "the lock was left behind");
  return { code, w, text, dir, kept: kept.filter((f) => f.endsWith(".db")) };
}

// What changes the live site: anything but a read, and but the backup request the app is asked for.
const sends = (w) => w.requests.filter((r) => /^(POST|PUT|DELETE) /.test(r) && !r.includes("/api/vfs/data/backup-requests/"));
const asked = (w) => w.requests.filter((r) => /^(PUT|DELETE) .*\/api\/vfs\/data\/backup-requests\//.test(r));
const T0 = Date.parse("2026-12-02T12:00:00Z");

test("a deploy copies the database, sends once, waits for the new commit, and prunes only what git deleted", async () => {
  const { code, w, text, kept } = await run();
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.deepEqual(w.lockAtPost, [true], "the zip was sent without the lock held");
  assert.equal(kept.length, 1);
  assert.match(text, new RegExp(`Copies are kept in ${w.copies.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}\\. They hold every password hash\\.`));
  assert.match(text, /says it runs [0-9a-f]{7}\./);
  // The old name of a renamed file, and a deleted file, go. The file renamed in letter case only
  // is the live file on a host that ignores case, and stays; so does the file deleted and added back.
  assert.deepEqual(w.deletes.sort(), ["public/old.txt", "public/vendor/x.LICENSE"]);
  assert.match(text, /only in letter case: public\/Logo\.png/);
  assert.ok(w.host.has("public/again.txt"));
  // The prune came after the site named the new commit.
  assert.ok(w.firstNamed > 0 && w.requests.findIndex((r) => r.startsWith("DELETE")) > w.firstNamed);
  assert.match(text, /Deployed [0-9a-f]{7}/);
  // The send waited until the activity log could show what happened before the checks.
  assert.ok(w.posts[0] - T0 >= TIMING.activityDelay);
});

test("a dry run copies nothing, sends nothing and deletes nothing, and says where copies go", async () => {
  const { code, w, text } = await run({}, ["--dry-run"]);
  assert.equal(code, 0, text);
  assert.deepEqual(sends(w), []);
  assert.deepEqual(asked(w), [], "the app was asked for a backup");
  assert.ok(!w.requests.some((r) => r.endsWith("/api/vfs/data/calories.db")), "the database was downloaded");
  assert.equal(w.blobReads, undefined, "a backup was downloaded");
  assert.ok(!fs.existsSync(w.copies));
  assert.match(text, /Copies are kept in .*They hold every password hash/);
  assert.match(text, /The running app takes backup requests/);
  assert.match(text, /The newest backup in the container is calories-2026-12-02T10-06-38Z\.db/);
  assert.match(text, /Would ask the running app for a backup of data\/calories\.db/);
  assert.match(text, /Dry run: nothing is in the way/);
});

test("--no-prune deletes nothing", async () => {
  const { code, w, text } = await run({}, ["--no-prune"]);
  assert.equal(code, 0, text);
  assert.deepEqual(w.deletes, []);
  assert.match(text, /Left on the host \(--no-prune\): public\/old\.txt/);
});

test("a site that does not come back fails the run, and nothing is pruned", async () => {
  const { code, w, text } = await run({ before: (dir, w) => (w.siteDown = true) });
  assert.equal(code, 2, text);
  assert.deepEqual(w.deletes, []);
  assert.match(text, /not answered 200 steadily/);
});

test("a deploy of the birth-year change that does not come up is never told to go back to the commit before it", async () => {
  let before;
  const withTheChange = (dir) => {
    before = git(dir, "rev-parse", "HEAD").trim();
    write(dir, "server/db.js", "export function keepBirthYears() {}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "the change");
  };
  const first = await run({ restartAfter: Infinity, before: (dir, w) => { withTheChange(dir); w.running = before.slice(0, 7); } }, ["--allow-other-commit"]);
  assert.equal(first.code, 2, first.text);
  assert.match(first.text, /Do not go back to a commit without keepBirthYears/);
  assert.doesNotMatch(first.text, /To go back/);
  // The next deploy, over a commit that has it: the one before is a way back.
  const next = await run({ restartAfter: Infinity, before: (dir, w) => {
    withTheChange(dir);
    w.running = git(dir, "rev-parse", "--short=7", "HEAD").trim();
    write(dir, "server/app.js", "v4\n");
    git(dir, "commit", "-q", "-am", "the next");
  } }, ["--allow-other-commit"]);
  assert.equal(next.code, 2, next.text);
  assert.match(next.text, /To go back, check out the previous commit/);
});

test("the old app answering 200 is not success: the run fails unless the site names the new commit", async () => {
  const { code, w, text } = await run({ restartAfter: Infinity });
  assert.equal(code, 2, text);
  assert.deepEqual(w.deletes, []);
  assert.match(text, /not known to run the new commit/);
});

test("redeploying the commit that already runs succeeds only after the app is seen restarting", async () => {
  const dir = clone();
  const short = git(dir, "rev-parse", "--short=7", "HEAD").trim();
  const ok = await run({ running: short });
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /may already have run/);
  assert.match(ok.text, /restarted at .*, after the build, and since then answers 200 and says it runs/);
  // The success came after the restart, not on the old process's answers.
  const restart = [...ok.w.builds.values()][0].startsAt;
  assert.ok(ok.w.now() > restart);

  const never = await run({ running: short, restartAfter: Infinity });
  assert.equal(never.code, 2, never.text);
  assert.match(never.text, /ran [0-9a-f]{7} before this build too, and the restart this build causes was not seen/);
  assert.deepEqual(never.w.deletes, []);
});

test("a first build that finished unseen and already runs gets no second zip", async () => {
  // The first build's record goes before anyone sees it end, but it built and the app runs it.
  // It goes at 35 s, ends at 37 s, and the app starts on it at 38 s, before the last look.
  const { code, w, text } = await run({ builds: () => ({ ms: 32_000, outcome: "vanishDone", restartAfter: 1000 }) });
  assert.equal(code, 0, text);
  assert.equal(w.taken, 1);
  assert.match(text, /No second zip was sent/);
});

test("after a resend, the build sent again must be seen restarting too", async () => {
  // The first build ends unseen at 50 s; its app starts only at 80 s, after the last look before
  // the second zip; from then the old build's process names the commit.
  const first = { ms: 45_000, outcome: "vanishDone", restartAfter: 30_000 };
  const ok = await run({ builds: (k) => (k === 1 ? first : { ms: 60_000, outcome: "ok" }) });
  assert.equal(ok.code, 0, ok.text);
  assert.equal(ok.w.taken, 2);
  assert.match(ok.text, /restarted at .*, after the build, and since then answers 200 and says it runs/);

  const never = await run({ builds: (k) => (k === 1 ? first : { ms: 60_000, outcome: "ok", restartAfter: Infinity }) });
  assert.equal(never.code, 2, never.text);
  assert.equal(never.w.taken, 2);
  assert.match(never.text, /ran [0-9a-f]{7} before this build too/);
});

test("a copy of the bytes taken while the database changed is not kept, and nothing is sent (--byte-copy)", async () => {
  let k = 0;
  const { code, w, text, kept } = await run({ onListData: (w) => (w.dbMtime = `2026-12-02T11:00:0${++k % 10}.0000000+00:00`) }, ["--byte-copy"]);
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.deepEqual(kept, []);
  assert.match(text, /stood still in 3 tries/);
});

test("a copy that is not a database is not kept, nothing is sent, and no unfinished copy is left", async () => {
  // The app's backup, downloaded from the container, and the bytes through Kudu (--byte-copy).
  for (const argv of [[], ["--byte-copy"]]) {
    const { code, w, text, kept } = await run({ db: Buffer.alloc(8192, "x") }, argv);
    assert.equal(code, 1, text);
    assert.deepEqual(sends(w), []);
    assert.deepEqual(kept, []);
    assert.match(text, /fails its check/);
  }
});

test("a setting changed during the copy stops the send at the last look", async () => {
  const { code, w, text } = await run({ onDownload: (w) => (w.lastModified = new Date(w.now()).toISOString().replace("Z", "")) });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.match(text, /Refused at the last look/);
});

test("a restart that shows in the activity log only after the checks still stops the send", async () => {
  const { code, w, text } = await run({
    onDownload: (w) => w.events.push({ group: "Database", time: new Date(w.now() - 10_000).toISOString(), operation: "Microsoft.Web/serverfarms/write", resourceId: "/subscriptions/sub/resourceGroups/Database/providers/Microsoft.Web/serverfarms/asp-certdrill" }),
  });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.match(text, /serverfarms\/write/);
});

test("another run holding the lock stops this one; a lock whose process is gone is taken over", async () => {
  const lock = (dir) => path.join(dir, ".git", "snapandlog-deploy.lock");
  const held = { pid: 777, since: "2026-12-02T11:55:00.000Z", commit: "x", folder: "elsewhere" };
  const busy = await run({ alivePids: [777], before: (dir) => fs.writeFileSync(lock(dir), JSON.stringify(held)) });
  assert.equal(busy.code, 1, busy.text);
  assert.deepEqual(sends(busy.w), []);
  assert.match(busy.text, /Another deploy from this clone is running \(process 777/);
  assert.deepEqual(JSON.parse(fs.readFileSync(lock(busy.dir), "utf8")), held);

  const stale = await run({ before: (dir) => fs.writeFileSync(lock(dir), JSON.stringify(held)) });
  assert.equal(stale.code, 0, stale.text);
  assert.ok(!fs.existsSync(`${lock(stale.dir)}.breaking`));

  // Another run is replacing the stale lock at this moment: this one stops, and touches neither file.
  const racing = await run({
    before: (dir) => {
      fs.writeFileSync(lock(dir), JSON.stringify(held));
      fs.writeFileSync(`${lock(dir)}.breaking`, "999");
    },
    alivePids: [],
  });
  assert.equal(racing.code, 1, racing.text);
  assert.match(racing.text, /taking over the stale lock/);
  assert.deepEqual(JSON.parse(fs.readFileSync(lock(racing.dir), "utf8")), held);
});

test("an unfinished copy left by an earlier run is deleted; copies where an earlier version kept them are reported and left", async () => {
  const left = "calories-2026-12-01T10-00-00Z-before-abcdef1.db.partial";
  const oldCopy = "calories-2026-12-01T09-00-00Z-before-abcdef1.db";
  const { code, text, dir, w } = await run({
    before: (dir, w) => {
      fs.mkdirSync(w.copies, { recursive: true });
      fs.writeFileSync(path.join(w.copies, left), "half");
      fs.mkdirSync(path.join(dir, ".git", "deploy-backups"));
      fs.writeFileSync(path.join(dir, ".git", "deploy-backups", oldCopy), "hashes");
    },
  });
  assert.equal(code, 0, text);
  assert.match(text, /Deleted 1 unfinished copy/);
  assert.ok(!fs.existsSync(path.join(w.copies, left)));
  assert.match(text, /1 file\(s\) from an earlier version of this script are in .*deploy-backups; they were left as they are/);
  assert.ok(fs.existsSync(path.join(dir, ".git", "deploy-backups", oldCopy)));
});

test("a build cut off with the site down is stopped for a person in minutes, not 20 (#75)", async () => {
  // A setting saved 9 s into the build restarts Kudu: the build dies with its record open, and
  // the app, its packages gone, crash-loops behind a 503.
  const { code, w, text } = await run({
    builds: () => ({ ms: Infinity, outcome: "hang" }),
    onTaken: (w, b) => {
      w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
      w.crashFrom = b.received + 25_000;
    },
  });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /may have cut the build off.*The site answers 503 \(not 200 since/);
  assert.match(text, /the site has not answered 200 since/);
  assert.match(text, /deploy by hand at once/);
  assert.ok(w.now() - T0 < 10 * MINUTE, `the run took ${Math.round((w.now() - T0) / 60_000)} minutes`);
});

test("one empty list read is not a gone record: no 'has gone', no second zip", async () => {
  const { code, w, text } = await run({ onTaken: (w, b) => (w.emptyAt = b.received + 15_000) });
  assert.ok(w.emptied, "the empty read did not happen");
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.doesNotMatch(text, /has gone|Sending it once more/);
});

test("a failed record Kudu leaves open is failed: the run goes on, and is never silent", async () => {
  const { code, w, text } = await run({ builds: (k) => (k === 1 ? { ms: 40_000, outcome: "failStuck" } : { ms: 60_000, outcome: "ok" }) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 2);
  assert.match(text, /Kudu says the deployment failed/);
  assert.ok(w.now() - T0 < 15 * MINUTE, `the run took ${Math.round((w.now() - T0) / 60_000)} minutes`);
});

test("a commit is known to name itself when server/.gitattributes stamps it, not the root's", async () => {
  // As this repository is laid out since the app standard owns the root's file. The old app
  // restarts after the build and still names the old commit: taken for one that cannot name
  // itself, the new commit would count as deployed on that restart alone.
  const { code, text } = await run({
    running: "0ld0000",
    restartAfter: Infinity,
    onTaken: (w, b) => { w.oldRestartAt = b.received + 90_000; },
    before: (dir) => {
      write(dir, ".gitattributes", "* text=auto eol=lf\n");
      write(dir, "server/.gitattributes", "version.txt export-subst\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "the attribute moves");
    },
  }, ["--allow-other-commit"]);
  assert.equal(code, 2, text);
  assert.doesNotMatch(text, /Deployed [0-9a-f]{7}|: the new commit runs/);
});

test("a setting change that restarts the OLD app mid-build never ends 'Deployed'", async () => {
  // The reviewer's N10: the build is cut off with its record open, and the old app restarts after
  // the send, still running the old commit. A look that ignored the commit would call it deployed.
  const { code, w, text } = await run({
    running: "0ld0000",
    builds: () => ({ ms: Infinity, outcome: "hang" }),
    onTaken: (w, b) => {
      w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
      w.oldRestartAt = b.received + 30_000;
    },
  });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Seen just now: the site answers 200 and says it runs 0ld0000; the app last started at .*, after the last zip was sent/);
  assert.doesNotMatch(text, /Deployed [0-9a-f]{7}|: the new commit runs/);
});

test("Kudu not answering for minutes mid-build: the watch says so at least once a minute, and goes on", async () => {
  // The list answers 502 from 20 s to 3 minutes into the build; that is no read, so no miss.
  const { code, w, text } = await run({ onTaken: (w, b) => (w.kuduDown = [b.received + 15_000, b.received + 180_000]) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Kudu is not answering .*answered 502.*still watching/);
  // The heartbeat says Kudu stopped answering, and when the verdict it repeats was reached (#174).
  assert.match(text, /\d+ s: still watching\. Kudu has not answered properly since .* \(it answered 502\); its last good answer was at .*\. The latest, at .*: building/);
  assert.doesNotMatch(text, /has gone|Sending it once more/);
});

test("Kudu not answering before the send: the run says so, with the status and how long, and sends nothing (#245)", async () => {
  const advice = /Try again over about an hour; if Kudu still does not answer, write what was seen on an issue and stop\. Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time \(docs\/deploy\.md, "When Kudu is not answering"\)\./;
  const cases = [
    // No answer at all in the first checks (the dry runs of 2026-12-03 ended in a bare TimeoutError).
    [["--dry-run"], { before: (dir, w) => (w.kuduHangs = [T0 - MINUTE, T0 + 60 * MINUTE]) },
      /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/[^ ]+ gave no answer in 30 s \(The operation was aborted due to timeout\)\. The site answers 200\./],
    // A 5xx to the deployments list in the first checks.
    [[], { before: (dir, w) => (w.kuduDown = [T0 - MINUTE, T0 + 60 * MINUTE]) },
      /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/deployments answered 502 after 0 s\. The site answers 200\./],
    // No answer at the last look before the send, after the copy was made.
    [[], { onSay: (w, line) => line.includes("Waiting") && line.includes("activity log") && (w.kuduHangs = [w.now(), w.now() + 60 * MINUTE]) },
      /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/deployments gave no answer in 30 s \(The operation was aborted due to timeout\)\. The site answers 200\./],
  ];
  for (const [argv, opts, said] of cases) {
    const { code, w, text } = await run(opts, argv);
    assert.equal(code, 1, text);
    assert.deepEqual(sends(w), []);
    assert.equal(w.posts.length, 0);
    assert.match(text, said);
    assert.match(text, advice);
    assert.doesNotMatch(text, /TimeoutError|\n\s+at /, "a stack trace was printed");
  }
});

test("Kudu answering 5xx, or not at all, to the backup request says Kudu is not answering, not to copy through Kudu", async () => {
  const cases = [
    [{ putStatus: 503 }, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/[^ ]+ answered 503 after 0 s\. The site answers 200\. Try again over about an hour/],
    [{ putStatus: 500 }, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/[^ ]+ answered 500 after 0 s\./],
    [{ putHangs: true }, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/[^ ]+ gave no answer in 30 s \(The operation was aborted due to timeout\)\./],
  ];
  for (const [opts, said] of cases) {
    const { code, w, text } = await run(opts);
    assert.equal(code, 1, text);
    assert.deepEqual(sends(w), []);
    assert.equal(w.posts.length, 0);
    assert.match(text, said);
    assert.doesNotMatch(text, /--byte-copy|--skip-backup|when asked to write the backup request/, text);
  }
  // A definite refusal is not Kudu being down: the advice stays.
  const refused = await run({ putStatus: 403 });
  assert.equal(refused.code, 1, refused.text);
  assert.match(refused.text, /Kudu answered 403 when asked to write the backup request\. To deploy all the same, pass --byte-copy/);
});

test("a wait for the app that ends with Kudu's listing unreadable says Kudu is not answering; one in which Kudu answered keeps the copy advice", async () => {
  const forever = (w) => [w.now(), w.now() + 60 * MINUTE];
  const where = /kudu\.test\/api\/vfs\/data\/backup-requests\/ /;
  const cases = [
    // No answer from just after the request file landed: the wait for the app to take it.
    [{ onPut: (w) => (w.kuduHangs = forever(w)) }, new RegExp(`- Kudu is not answering: ${where.source}gave no answer in 30 s \\(The operation was aborted due to timeout\\)\\.`)],
    // 502 to everything from just after it landed.
    [{ onPut: (w) => (w.kudu502 = forever(w)) }, new RegExp(`- Kudu is not answering: ${where.source}answered 502 after 0 s\\. The site answers 200\\.`)],
    // 502 to everything once the app has taken the request: the wait for its answer.
    [{ neverAnswer: true, onSay: (w, line) => /The app took the request/.test(line) && (w.kudu502 = forever(w)) }, new RegExp(`- Kudu is not answering: ${where.source}answered 502 after 0 s\\.`)],
  ];
  for (const [opts, said] of cases) {
    const { code, w, text } = await run(opts);
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.match(text, said);
    assert.doesNotMatch(text, /--byte-copy|did not take the backup request|gave no answer in 10 minutes/, text);
  }
  // Kudu failed for a while but answered at the last look: the app's silence is what is reported.
  const back = await run({ neverPickup: true, onPut: (w) => (w.kudu502 = [w.now(), w.now() + 20_000]) });
  assert.equal(back.code, 1, back.text);
  assert.match(back.text, /The running app did not take the backup request in 2 minutes, so no copy was made\..*--byte-copy/);
});

test("--byte-copy: a 5xx to the database read is Kudu not answering; a 404 is a refusal", async () => {
  const down = await run({ dbStatus: 502 }, ["--byte-copy"]);
  assert.equal(down.code, 1, down.text);
  assert.match(down.text, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/calories\.db answered 502 after 0 s\. The site answers 200\./);
  assert.doesNotMatch(down.text, /when asked for the database/);
  const missing = await run({ dbStatus: 404 }, ["--byte-copy"]);
  assert.equal(missing.code, 1, missing.text);
  assert.match(missing.text, /Kudu answered 404 when asked for the database\./);
});

test("a 500 from Kudu to the deployments list before the send is Kudu not answering", async () => {
  const { code, w, text } = await run({ kuduDownStatus: 500, before: (dir, w) => (w.kuduDown = [T0 - MINUTE, T0 + 60 * MINUTE]) });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.equal(w.posts.length, 0);
  assert.match(text, /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/deployments answered 500 after 0 s\. The site answers 200\./);
});

test("a 500 from Kudu mid-build: the heartbeat says Kudu has not answered properly, and no second zip is sent", async () => {
  const { code, w, text } = await run({ kuduDownStatus: 500, onTaken: (w, b) => (w.kuduDown = [b.received + 15_000, b.received + 3 * MINUTE]) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /still watching\. Kudu has not answered properly since .* \(it answered 500\); its last good answer was at /);
});

test("a 403 from Kudu mid-build does not make the heartbeat say Kudu has not answered properly", async () => {
  const { code, w, text } = await run({ kuduDownStatus: 403, onTaken: (w, b) => (w.kuduDown = [b.received + 15_000, b.received + 3 * MINUTE]) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  // The watch names the 403, and a heartbeat is printed next, while Kudu still answers it.
  assert.match(text, /kudu\.test\/api\/deployments answered 403\); still watching\.\n {2}\d+ s: still watching\. The latest, at /);
  assert.doesNotMatch(text, /Kudu has not answered properly/);
});

test("a listed answer that Kudu answers 500 to reading ends the wait at its limit: Kudu is not answering", async () => {
  const { code, w, text } = await run({ answerStatus: () => 500 });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.equal(w.posts.length, 0);
  assert.match(text, /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/[^ ]+\.json answered 500 after 0 s\. The site answers 200\./);
  assert.doesNotMatch(text, /--byte-copy/, text);
});

test("--byte-copy: a 500 to the database read is Kudu not answering", async () => {
  const { code, w, text } = await run({ dbStatus: 500 }, ["--byte-copy"]);
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.match(text, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/calories\.db answered 500 after 0 s\. The site answers 200\./);
  assert.doesNotMatch(text, /when asked for the database/);
});

test("the seconds in a 'gave no answer' line are rounded to the nearest whole second", async () => {
  // Resource Manager's answer about the app fails as a time limit does, after exactly ms on the clock.
  for (const [ms, seconds] of [[1400, 1], [1600, 2]]) {
    const { code, w, text } = await run({
      before: (dir, w) => {
        const fetch = w.fetch;
        w.fetch = async (url, init) => {
          if (!url.includes("/sites/snapandlog?")) return fetch(url, init);
          w.advance(w.now() + ms);
          throw timedOut();
        };
      },
    });
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.ok(text.includes(`/snapandlog gave no answer in ${seconds} s (The operation was aborted due to timeout).`), text);
  }
});

test("Kudu not answering while the site is down too does not say to wait an hour", async () => {
  const { code, w, text } = await run({ before: (dir, w) => { w.kuduDown = [T0 - MINUTE, T0 + 60 * MINUTE]; w.siteBrokenFrom = T0 - MINUTE; } }, ["--site-down-ok"]);
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.match(text, /- Kudu is not answering: kudu\.test\/api\/deployments answered 502 after 0 s\. The site answers 503\. /);
  assert.match(text, /The site is not answering 200 either, and waiting about an hour is for a site that is up: tell Josh now\./);
  assert.doesNotMatch(text, /Try again over about an hour/);
  assert.match(text, /Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time/);
});

test("a fetch that never reaches Kudu because of this machine is not reported as Kudu not answering", async () => {
  const fault = (code, message) => () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(message), { code }) });
  for (const [code, message] of [["ENOTFOUND", "getaddrinfo ENOTFOUND kudu.test"], ["EAI_AGAIN", "getaddrinfo EAI_AGAIN kudu.test"], ["ENETUNREACH", "connect ENETUNREACH 10.0.0.1:443"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "unable to verify the first certificate"]]) {
    const run1 = await run({ kuduFetchError: fault(code, message) });
    assert.equal(run1.code, 1, run1.text);
    assert.deepEqual(sends(run1.w), []);
    assert.match(run1.text, new RegExp(`- This machine could not reach Kudu: kudu\\.test/api/[^ ]+ failed with fetch failed \\(${code}: ${message.replace(/[.]/g, "\\.")}\\)\\. `), run1.text);
    assert.match(run1.text, /The site answers 200\./);
    assert.doesNotMatch(run1.text, /Kudu is not answering|Try again over about an hour/);
    assert.match(run1.text, /Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time\./);
  }
  // A reset connection could be Kudu's doing: it stays "not answering".
  const reset = await run({ kuduFetchError: fault("ECONNRESET", "read ECONNRESET") });
  assert.match(reset.text, /- Kudu is not answering: kudu\.test\/api\/[^ ]+ gave no answer in 0 s \(fetch failed: ECONNRESET\)\./);
});

test("a fetch that fails on this machine mid-build: the watch and the heartbeat say it is this machine, not Kudu", async () => {
  const fault = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND kudu.test"), { code: "ENOTFOUND" }) });
  const { code, w, text } = await run({
    restartAfter: 5 * MINUTE,
    kuduFetchError: fault,
    kuduFetchErrorInWindow: true,
    onTaken: (w, b) => (w.kuduFetchErrorIn = [b.received + 15_000, b.received + 3 * MINUTE]),
  });
  assert.equal(code, 0, text);
  assert.match(text, /  This machine could not reach Kudu \(fetch failed \(ENOTFOUND: getaddrinfo ENOTFOUND kudu\.test\)\); still watching\./);
  assert.match(text, /still watching\. This machine has not reached Kudu since .* \(fetch failed \(ENOTFOUND: getaddrinfo ENOTFOUND kudu\.test\)\); its last good answer was at /);
  assert.doesNotMatch(text, /Kudu is not answering|Kudu has not answered properly/);
});

test("a record that comes back while the site is down stops the resend's wait for a person", async () => {
  // The record goes at 20 s and comes back at 40 s, open; meanwhile the app crash-loops.
  const { code, w, text } = await run({
    kuduLock: false,
    builds: () => ({ ms: Infinity, outcome: "relist", vanishAt: 20_000, relistAt: 40_000 }),
    onTaken: (w, b) => (w.crashFrom = b.received + 25_000),
  });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /is still open, and the site has not answered 200 since/);
  assert.match(text, /deploy by hand at once/);
  assert.ok(w.now() - T0 < 12 * MINUTE, `the run took ${Math.round((w.now() - T0) / 60_000)} minutes`);
});

test("the id in Kudu's 202 names our build, even when another build record is listed as newer", async () => {
  // Another deploy's record, received 3 s after ours and never ending, would be the newest record
  // since the send. SCM-DEPLOYMENT-ID, which the live Kudu sends, says which record is ours.
  const foreign = (w, b) => {
    if (w.taken === 1) w.records.unshift({ id: "other-1", status: 1, complete: false, deployer: "OneDeploy", is_temp: false, status_text: "", received_time: iso(b.received + 3000), end_time: null });
  };
  const byId = await run({ onTaken: foreign });
  assert.equal(byId.code, 0, byId.text);
  assert.equal(byId.w.posts.length, 1);
  assert.match(byId.text, /SCM-DEPLOYMENT-ID: build-1/);
  assert.match(byId.text, /Build record build-1 \(received .*, after the send\) finished/);
  assert.doesNotMatch(byId.text, /other-1|did not show it/);
  // Without the id the newest record is taken, the other deploy's, and only the last look at the
  // site finds that ours ran.
  const inferred = await run({ noTrackingId: true, onTaken: foreign });
  assert.equal(inferred.code, 0, inferred.text);
  assert.equal(inferred.w.posts.length, 1);
  assert.match(inferred.text, /Kudu's records did not show it, but the site answers 200 and says it runs/);
});

test("a build cut off with its record left open is not sent over: the run ends with exit 2 for a person", async () => {
  const { code, w, text } = await run({
    builds: () => ({ ms: Infinity, outcome: "hang" }),
    onTaken: (w, b) => {
      if (w.taken === 1) w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
    },
  });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /configuration changed at .* after Kudu took the zip .*Kudu's record of it is still open, so it is not called dead/);
  assert.match(text, /still open 20 minutes after it took the zip/);
  // The failure says what was seen, not a guess.
  assert.match(text, /Seen just now: the site answers 200 and does not say which commit it runs/);
  assert.doesNotMatch(text, /may be down/);
});

test("a build whose record vanishes is sent once more, after the app has settled", async () => {
  const { code, w, text } = await run({
    builds: (k) => (k === 1 ? { ms: Infinity, outcome: "vanish" } : { ms: 60_000, outcome: "ok" }),
    onTaken: (w, b) => {
      if (w.taken === 1) w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
    },
  });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 2);
  assert.match(text, /record of the build has gone/);
  assert.ok(w.posts[1] - Date.parse(`${w.lastModified}Z`) >= TIMING.quietAfterConfig, "sent again before the app settled");
});

test("a crash-looping app does not stop the resend while the site is down (#75)", async () => {
  // The cut-off build leaves an app that cannot start: it restarts every 90 s and / answers 503.
  const { code, w, text } = await run({
    builds: (k) => (k === 1 ? { ms: Infinity, outcome: "vanish" } : { ms: 60_000, outcome: "ok" }),
    onTaken: (w, b) => {
      if (w.taken !== 1) return;
      w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
      w.crashFrom = b.received + 25_000;
    },
  });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 2);
  assert.doesNotMatch(text, /Waiting: The app started at/);
  assert.match(text, /says it runs [0-9a-f]{7}/);
});

test("with the site down and the app crash-looping, --site-down-ok lets the fix be deployed", async () => {
  const down = await run({ crashFrom: -30 * 60_000 });
  assert.equal(down.code, 1, down.text);
  assert.deepEqual(sends(down.w), []);
  assert.match(down.text, /answered 503/);
  assert.match(down.text, /The app started at .*--site-down-ok/);

  const fix = await run({ crashFrom: -30 * 60_000 }, ["--site-down-ok"]);
  assert.equal(fix.code, 0, fix.text);
  assert.equal(fix.w.posts.length, 1);
  assert.match(fix.text, /with the site down \(--site-down-ok\) that does not stop the deploy/);
});

test("a build silent for minutes with its record open is never sent over, even where Kudu would take a second", async () => {
  // Silent from 20 s to 6 minutes, then it builds (the reviewer's quietnpm).
  const quiet = await run({ kuduLock: false, builds: () => ({ ms: 6 * MINUTE, outcome: "quiet" }) });
  assert.equal(quiet.code, 0, quiet.text);
  assert.equal(quiet.w.posts.length, 1);
  assert.match(quiet.text, /no new line for .*still open, so it is not called dead/);

  // Silent for good, record open: one zip, then exit 2.
  const stall = await run({ kuduLock: false, builds: () => ({ ms: Infinity, outcome: "stall" }) });
  assert.equal(stall.code, 2, stall.text);
  assert.equal(stall.w.posts.length, 1);
  assert.match(stall.text, /still open 20 minutes after it took the zip/);
});

test("Kudu's temporary record and its going are normal: one zip, exit 0 (#160)", async () => {
  // As on 2026-12-02: a temporary "Receiving changes." record at once, the build's own record 5 s
  // later, the temporary one gone when the build ends. The script once followed the temporary
  // record, read its going as the build dying, and sent the zip twice.
  const { code, w, text } = await run();
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.equal(w.taken, 1);
  assert.match(text, /Kudu is receiving the zip \(its temporary record\)/);
  assert.doesNotMatch(text, /has gone|Sending it once more|FAILED/);
  assert.match(text, /Location: kudu\.test\/api\/deployments\/latest\?deployer=OneDeploy/);
});

test("a build record replaced by another since the send is followed, not called dead", async () => {
  // The record followed goes at 20 s, but a second build record received since the send runs on
  // and succeeds: that one is ours.
  const { code, w, text } = await run({ builds: () => ({ ms: 70_000, outcome: "replaced" }) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /But build build-1-, received since the zip was sent, is running: following it/);
  assert.match(text, /Build record build-1-b \(received .*, after the send\) finished/);
});

test("a build that succeeded since the send is ours when the record followed goes", async () => {
  // Another record, received after ours, carries the build to its end; ours goes later.
  const { code, w, text } = await run({ builds: () => ({ ms: 15_000, outcome: "replacedDone" }) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /record of the build has gone.*But a build received after the zip was sent \(build-1-\) finished at .*: that is ours\./);
});

test("a build record that comes back while a second zip is considered is waited for, not sent over", async () => {
  // The record goes at 20 s and comes back at 40 s, during the last look before a second zip.
  const { code, w, text } = await run({ kuduLock: false, builds: () => ({ ms: 120_000, outcome: "relist", vanishAt: 20_000, relistAt: 40_000 }) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /is still open; no second zip is sent while it is/);
  assert.match(text, /The first build finished after all/);
});

test("a site that already runs the commit, from an app started since the send, gets no second zip", async () => {
  // The first build's record vanishes before anyone sees it end, but it built and the app runs
  // it; the second send is refused. Before saying FAILED, the script looks at the site.
  const { code, w, text } = await run({
    // It goes at 15 s, builds at 20 s, the app starts on it 5 s later; a setting written just after
    // the send holds the resend back until long after that start, and then the zip is refused.
    builds: () => ({ ms: 20_000, outcome: "vanishDone", vanishAt: 15_000, restartAfter: 5000 }),
    onTaken: (w, b) => (w.lastModified = new Date(b.received + 2000).toISOString().replace("Z", "")),
    answer: (k) => (k === 2 ? 400 : 0),
  });
  assert.equal(code, 0, text);
  assert.equal(w.taken, 1);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Kudu's records did not show it, but the site answers 200 and says it runs [0-9a-f]{7}; the app last started at .*after the last zip was sent.*No second zip was sent/);
  assert.match(text, /Deployed [0-9a-f]{7}/);
});

test("before saying FAILED the site is looked at: naming the commit after a restart since the send is a deploy", async () => {
  // Kudu's record stays open for good, but the app started on the new commit 90 s after the send.
  const ok = await run({ builds: () => ({ ms: Infinity, outcome: "hang" }), onTaken: (w, b) => (w.appStartsAt = b.received + 85_000) });
  assert.equal(ok.code, 0, ok.text);
  assert.equal(ok.w.posts.length, 1);
  assert.match(ok.text, /Looking at the site before calling it a failure\.\n {2}Kudu's records did not show it, but the site answers 200 and says it runs/);
  assert.doesNotMatch(ok.text, /FAILED/);
  // The same with an app that never started on it: FAILED, saying what was seen.
  const no = await run({ builds: () => ({ ms: Infinity, outcome: "hang" }) });
  assert.equal(no.code, 2, no.text);
  assert.match(no.text, /Seen just now: the site answers 200 and does not say which commit it runs; the app last started at .*, before the last zip was sent/);
});

test("a Resource Manager address is printed without the subscription id", async () => {
  const { code, text } = await run({ before: (dir, w) => (w.armFails = true) });
  assert.equal(code, 1, text);
  assert.match(text, /arm\.test\/…\/snapandlog answered 502/);
  assert.doesNotMatch(text, /subscriptions\//);
});

test("a slow build that is still logging is never sent again", async () => {
  const { code, w, text } = await run({ kuduLock: false, builds: () => ({ ms: 4.5 * MINUTE, outcome: "ok" }) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.doesNotMatch(text, /cut off|no new line|Sending it once more/);
});

test("a build still logging after 20 minutes ends the run without sending again", async () => {
  const { code, w, text } = await run({ builds: () => ({ ms: Infinity, outcome: "endless" }) });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /not sent again/);
});

test("a build that fails twice ends the run, sent twice at most", async () => {
  const { code, w, text } = await run({ builds: () => ({ ms: 50_000, outcome: "fail" }) });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 2);
});

test("a zip Kudu never recorded is sent once more", async () => {
  const { code, w, text } = await run({ answer: (k) => (k === 1 ? 502 : 0) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 2);
  assert.match(text, /no build record for the zip/);
});

test("a build record Kudu lists late is found, not sent over", async () => {
  // Kudu shows only its temporary record for 3 minutes, then the build's record, which builds.
  const { code, w, text } = await run({ buildRecordAfter: 3 * MINUTE });
  assert.equal(code, 0, text);
  assert.equal(w.taken, 1, "a second build was taken");
  assert.equal(w.posts.length, 1);
  assert.match(text, /only its temporary record/);
  assert.match(text, /The first build finished after all/);
});

test("a definite refusal from Kudu ends the run at once with nothing deployed", async () => {
  for (const status of [400, 404, 413, 403]) {
    const { code, w, text } = await run({ answer: () => status });
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 1);
    assert.match(text, new RegExp(`refused the zip \\(${status}\\)`));
  }
});

test("a 409 to the first send is a refusal", async () => {
  const { code, w, text } = await run({ answer: () => 409 });
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 1);
});

test("an unreadable configuration time refuses, unless --unknown-config-time-ok", async () => {
  const off = await run({ before: (dir, w) => (w.lastModified = undefined) });
  assert.equal(off.code, 1, off.text);
  assert.deepEqual(sends(off.w), []);
  assert.match(off.text, /--unknown-config-time-ok/);
  const on = await run({ before: (dir, w) => (w.lastModified = undefined) }, ["--unknown-config-time-ok"]);
  assert.equal(on.code, 0, on.text);
});

test("a build record with no end time still ends the run", async () => {
  const { code, text } = await run({ noEndTime: true });
  assert.equal(code, 0, text);
});

test("the copy is the app's own backup, asked for before the zip, confirmed in the container and downloaded (#129)", async () => {
  const { code, w, text, kept } = await run();
  assert.equal(code, 0, text);
  assert.equal(w.backupsTaken, 1);
  assert.deepEqual(asked(w).map((r) => r.replace(/^.*\//, "")), ["deploy-20261202T120000Z-00000001.request"]);
  const put = w.requests.findIndex((r) => r.startsWith("PUT") && r.includes("/backup-requests/"));
  const post = w.requests.findIndex((r) => r.startsWith("POST"));
  assert.ok(put >= 0 && put < post, "the backup was asked for after the zip was sent");
  assert.match(text, /Asked the running app for a backup at 2026-12-02T12:00:00Z \(data\/backup-requests\/deploy-20261202T120000Z-00000001\.request\)/);
  assert.match(text, /The app took the request \d+ s after it was made, and is backing up/);
  assert.match(text, /The app stored calories-2026-12-02T12-00-15Z\.db \(\d+ bytes\), taken 15 s after the request/);
  assert.match(text, /integrity_check ok; a copy of calories-2026-12-02T12-00-15Z\.db, which stays in the backups container/);
  // What is kept here is the blob the app stored, byte for byte, and never the file's bytes.
  assert.equal(kept.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(w.copies, kept[0])), w.db);
  assert.ok(!w.requests.some((r) => r.endsWith("/api/vfs/data/calories.db")), "the file's bytes were read");
  assert.ok(w.requests.some((r) => r === `HEAD ${CONTAINER}/calories-2026-12-02T12-00-15Z.db`), "the blob was not confirmed first");
});

test("an app from before #129 refuses in the checks, before anything is asked; --byte-copy copies the bytes as before", async () => {
  const old = await run({ takesRequests: false });
  assert.equal(old.code, 1, old.text);
  assert.deepEqual(sends(old.w), []);
  assert.deepEqual(asked(old.w), []);
  assert.match(old.text, /Refused\. Nothing was copied or sent:\n {2}- The running app does not take backup requests: there is no data\/backup-requests on the host .*--byte-copy/);

  const bytes = await run({ takesRequests: false }, ["--byte-copy"]);
  assert.equal(bytes.code, 0, bytes.text);
  assert.deepEqual(asked(bytes.w), []);
  assert.equal(bytes.w.blobReads, undefined);
  assert.ok(bytes.w.requests.some((r) => r.endsWith("/api/vfs/data/calories.db")));
  assert.match(bytes.text, /A copy of the file's bytes \(--byte-copy\)/);
  assert.equal(bytes.kept.length, 1);

  // The dry run says the same, as a dry run should.
  const dry = await run({ takesRequests: false }, ["--dry-run"]);
  assert.equal(dry.code, 1, dry.text);
  assert.match(dry.text, /does not take backup requests/);
});

test("a backups container this account cannot read refuses in the checks (#129)", async () => {
  const { code, w, text } = await run({ before: (dir, w) => (w.storageDown = true) });
  assert.equal(code, 1, text);
  assert.deepEqual(asked(w), []);
  assert.match(text, /The backups container could not be read \(blob\.test\/backups answered 403 \(AuthorizationPermissionMismatch\)\)\. To deploy all the same, pass --byte-copy/);
});

test("--skip-backup asks for nothing and reads no container", async () => {
  const { code, w, text, kept } = await run({ takesRequests: false, before: (dir, w) => (w.storageDown = true) }, ["--skip-backup"]);
  assert.equal(code, 0, text);
  assert.deepEqual(asked(w), []);
  assert.ok(!w.requests.some((r) => r.includes(BLOB)));
  assert.deepEqual(kept, []);
  assert.match(text, /Skipped \(--skip-backup\)/);
});

test("a listed answer that Kudu answers 5xx to reading ends the wait at its limit: Kudu is not answering", async () => {
  // Seen as taken first, and answered between two looks (never seen as taken).
  for (const answersBetweenLooks of [false, true]) {
    const { code, w, text } = await run({ answersBetweenLooks, answerStatus: () => 502 });
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.deepEqual(sends(w), []);
    assert.match(text, /Refused\. Nothing was sent:\n {2}- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/[^ ]+\.json answered 502 after 0 s\. The site answers 200\./);
    assert.match(text, /\d+ s: the app has answered, but Kudu answered 502 when asked for the answer\./);
    assert.doesNotMatch(text, /--byte-copy|did not take the backup request|gave no answer in 10 minutes/, text);
    // The limit on the app's answer, not the 2 minutes for taking the request.
    const ended = w.said.at(-1).at - T0;
    assert.ok(ended >= TIMING.backupWait && ended < TIMING.backupWait + MINUTE, `ended after ${ended / 1000} s`);
  }
});

test("a listed answer whose read Kudu keeps refusing with a 404 ends the wait at its limit, with the copy advice", async () => {
  const { code, w, text } = await run({ answerStatus: () => 404 });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.match(text, /The app answered the backup request, but its answer could not be read in 10 minutes: Kudu answered 404 when asked for it\. To deploy all the same, pass --byte-copy/);
});

test("a listed answer whose read fails once is read at the next look, and the deploy goes on", async () => {
  const { code, w, text } = await run({ answerStatus: (k) => (k === 1 ? 502 : null) });
  assert.equal(code, 0, text);
  assert.equal(w.answerReads, 2);
  assert.equal(w.posts.length, 1);
});

test("a listing whose body does not come in time is Kudu not answering when the wait ends", async () => {
  const { code, w, text } = await run({ stalledListing: true });
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.match(text, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/ gave no answer in \d+ s \(The operation was aborted due to timeout\)\./);
  assert.doesNotMatch(text, /--byte-copy|did not take the backup request/, text);
});

test("an answer file whose body does not come, or is cut off, ends the run at once as Kudu not answering", async () => {
  for (const [answerBody, error] of [[timedOut, "The operation was aborted due to timeout"], [droppedConnection, "terminated: UND_ERR_SOCKET"]]) {
    const { code, w, text } = await run({ answerBody });
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.deepEqual(sends(w), []);
    assert.ok(text.includes("Refused. Nothing was sent:\n  - Kudu is not answering: kudu.test/api/vfs/data/backup-requests/"), text);
    assert.ok(text.includes(`.json gave no answer in 0 s (${error}). The site answers 200.`), text);
    assert.doesNotMatch(text, /\n\s+at |--byte-copy/, text);
    assert.ok(w.said.at(-1).at - T0 < MINUTE, "it waited for another look");
  }
});

test("a listing cut off by a dropped connection is Kudu not answering when the wait ends; one that is not JSON keeps the copy advice", async () => {
  const cut = await run({ cutListing: true });
  assert.equal(cut.code, 1, cut.text);
  assert.deepEqual(sends(cut.w), []);
  assert.match(cut.text, /- Kudu is not answering: kudu\.test\/api\/vfs\/data\/backup-requests\/ gave no answer in 0 s \(terminated: UND_ERR_SOCKET\)\./);
  assert.doesNotMatch(cut.text, /\n\s+at |--byte-copy|did not take the backup request/, cut.text);
  const html = await run({ htmlListing: true });
  assert.equal(html.code, 1, html.text);
  assert.deepEqual(sends(html.w), []);
  assert.match(html.text, /The running app did not take the backup request in 2 minutes.*--byte-copy/);
  assert.doesNotMatch(html.text, /\n\s+at |Kudu is not answering/, html.text);
});

test("a dropped connection under Resource Manager's answer is not reported as Kudu not answering", async () => {
  const { code, w, text } = await run({ cutArm: true });
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.match(text, /Refused\. Nothing was sent:\n {2}- arm\.test\/…\/snapandlog answered, but its body did not come whole \(terminated: UND_ERR_SOCKET\)\./);
  assert.doesNotMatch(text, /Kudu is not answering/, text);
});

test("--byte-copy: a listing of data/ answered 404 is a refusal in one line, in the checks and in step 2", async () => {
  for (const dataListStatus of [() => 404, (w) => (w.out.some((l) => l.includes("2. A copy")) ? 404 : null)]) {
    const { code, w, text } = await run({ dataListStatus }, ["--byte-copy"]);
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.match(text, /Refused\. Nothing was sent:\n {2}- kudu\.test\/api\/vfs\/data\/ answered 404(\n|$)/);
    assert.doesNotMatch(text, /\n\s+at /, text);
  }
});

test("a request the app never takes is withdrawn after 2 minutes, and nothing is sent (#129)", async () => {
  const { code, w, text, kept } = await run({ neverPickup: true });
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.deepEqual(kept, []);
  assert.deepEqual(w.withdrawn, ["deploy-20261202T120000Z-00000001.request"]);
  assert.equal(w.asks.size, 0, "the request was left for the next app to act on");
  assert.match(text, /The running app did not take the backup request in 2 minutes, so no copy was made\..*--byte-copy/);
});

test("a request the app took but never answered refuses after 10 minutes (#129)", async () => {
  const { code, w, text } = await run({ neverAnswer: true });
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.match(text, /The app took the request .* and is backing up/);
  assert.match(text, /The app took the backup request but gave no answer in 10 minutes/);
});

test("a backup the app says failed, or answers wrongly, is no copy, and nothing is sent (#129)", async () => {
  const cases = [
    [() => ({ stored: false, error: "Blob storage refused the backup (HTTP 403, AuthorizationPermissionMismatch)." }), /The app's backup failed: Blob storage refused the backup \(HTTP 403, AuthorizationPermissionMismatch\)\./],
    [(w, a) => ({ ...a, name: "calories-2026-12-02T11-00-00Z.db" }), /was taken before the request/],
    [(w, a) => ({ ...a, name: "../data/calories.db" }), /not in the form expected/],
    [(w, a) => ({ ...a, bytes: a.bytes + 1 }), /The backups container answered 200 with \d+ bytes, not \d+/],
    [(w, a) => ({ ...a, name: "calories-2026-12-02T12-59-59Z.db" }), /The backups container answered 404 for calories-2026-12-02T12-59-59Z\.db/],
  ];
  for (const [backupAnswer, said] of cases) {
    const { code, w, text, kept } = await run({ backupAnswer });
    assert.equal(code, 1, text);
    assert.equal(w.posts.length, 0);
    assert.deepEqual(kept, []);
    assert.match(text, said);
  }
});

test("a download that is not the size the container gave is no copy, even when SQLite would open it (#129)", async () => {
  // Bytes after a database's last page leave it a database that passes integrity_check: only the
  // size tells this download from the blob.
  const { code, w, text, kept } = await run({ downloadExtra: 4096 });
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.deepEqual(kept, []);
  assert.match(text, /The download of calories-.*\.db has \d+ bytes, not \d+/);
});

test("with every Kudu and Resource Manager answer taking 25 s, the watch still speaks every minute (#174)", async () => {
  // The reviewer's slowkudu: one pass of the build watch took about 2.5 minutes, and the watch
  // was silent for 136 s. run() fails any gap over 70 s after "4. Deploying".
  const { code, w, text } = await run({ onTaken: (w, b) => (w.slow = [b.received, b.received + 3 * MINUTE, 25_000]) });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /still watching\. Waiting \d+ s for kudu\.test\/api\/[^ ]+ to answer\./);
});

test("once Kudu answers again, the heartbeat stops saying it does not (#174)", async () => {
  // Kudu's list answers 502 from 15 s to 3 minutes into the build, which ends meanwhile; the app
  // starts on it only 5 minutes after the build, so the site watch is quiet and the heartbeat speaks.
  const { code, w, text } = await run({
    restartAfter: 5 * MINUTE,
    onTaken: (w, b) => (w.kuduDown = [b.received + 15_000, b.received + 3 * MINUTE]),
  });
  assert.equal(code, 0, text);
  const beats = w.said.filter((s) => /still watching/.test(s.line));
  const end = w.kuduDown[1];
  assert.ok(beats.some((s) => s.at < end && /Kudu has not answered properly since/.test(s.line)), "no heartbeat said Kudu was not answering");
  const after = beats.filter((s) => s.at > end + 20_000);
  assert.ok(after.length > 0, "no heartbeat after Kudu answered again");
  for (const s of after) assert.doesNotMatch(s.line, /Kudu has not answered properly/);
});

test("a Location header that is not an address is printed as it came, and the build is watched (#174)", async () => {
  const { code, w, text } = await run({ location: "http://[bad" });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Location \(not an address\): http:\/\/\[bad; SCM-DEPLOYMENT-ID: build-1/);
  assert.match(text, /Deployed [0-9a-f]{7}/);
});

test("a failure lists every build record since the send, ours among them, when the watch followed another (#174)", async () => {
  // The reviewer's ourfailidnever: the 202 names a record that never appears, our build fails
  // 30 s in, and another deploy's record, received 3 s after ours, runs for good.
  const { code, w, text } = await run({
    trackingId: "nope",
    builds: () => ({ ms: 30_000, outcome: "fail" }),
    onTaken: (w, b) => w.records.unshift({ id: "other-1", status: 1, complete: false, deployer: "OneDeploy", is_temp: false, status_text: "", received_time: iso(b.received + 3000), end_time: null }),
  });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Kudu's build records received since the zip was sent, newest first:\n {4}other-1: received .*, building, still open\n {4}build-1: received .*, failed \(Running oryx build\.\.\.\), ended at .*\n\nFAILED/);
});

test("the site's down time counts only while the build is suspect without a break (#174)", async () => {
  // A setting written 9 s into the build, and the app crash-looping from 10 s. The log is silent
  // from 10 s to 2 minutes (suspect, the site down), writes at 2 minutes (not suspect), then is
  // silent again until the build ends at 8 minutes (suspect again from 7). An old down time kept
  // through the break would stop the run at 7 minutes; counted afresh, the build ends first.
  const { code, w, text } = await run({
    builds: () => ({ ms: 8 * MINUTE, outcome: "ok", logGaps: [[10_000, 110_000], [130_000, Infinity]] }),
    onTaken: (w, b) => {
      w.lastModified = new Date(b.received + 9_000).toISOString().replace("Z", "");
      w.crashFrom = b.received + 10_000;
    },
  });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /may have cut the build off.*The site answers 503 \(not 200 since/);
  assert.match(text, /no new line for .*The site answers 503 \(not 200 since/);
  assert.doesNotMatch(text, /has not answered 200 since|FAILED/);
});

test("a miss, a failed read, then a miss is not a gone record (#174)", async () => {
  const { code, w, text } = await run({
    onTaken: (w, b) => {
      w.glitchAt = b.received + 15_000;
      w.glitches = ["empty", "502", "empty"];
    },
  });
  assert.equal(w.glitches.length, 0, "the glitches did not all happen");
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 1);
  assert.doesNotMatch(text, /has gone|Sending it once more/);
});

test("a second zip Kudu refuses is no send: the look before FAILED still counts from the first (#174)", async () => {
  // The first build's record goes before anyone sees it end, but it built and the app starts on
  // it at 38 s. Five minutes later, the look before a second zip meets one 503 in its middle, so
  // it is not steady, and Kudu refuses the second zip with a 400. The look before FAILED must
  // count the app's start from the first send, the last one Kudu may have taken: the new commit
  // runs, and the deploy ends well.
  const { code, w, text } = await run({
    builds: () => ({ ms: 32_000, outcome: "vanishDone", restartAfter: 1000 }),
    answer: (k) => (k === 2 ? 400 : 0),
    onSite: (w) => {
      if (w.blipIn === undefined && w.out.at(-1)?.includes("Looking at the site before sending a second zip")) w.blipIn = 3;
    },
  });
  assert.equal(code, 0, text);
  assert.equal(w.posts.length, 2);
  assert.equal(w.taken, 1);
  assert.match(text, /Kudu refused the zip \(400\)/);
  assert.match(text, /Looking at the site before calling it a failure\.\n {2}Kudu's records did not show it, but the site answers 200 .*after the last zip was sent/);
  assert.doesNotMatch(text, /FAILED/);
});

test("a watch that every other rule would let run for ever ends at 22 minutes (#174)", async () => {
  // Every 30 s the record running goes and a new one, received that moment, runs on: each is
  // followed under the rule above every other, and none gets old enough to give up on.
  const { code, w, text } = await run({ builds: () => ({ ms: Infinity, outcome: "relay" }) });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Watched for 22 minutes since the zip was sent/);
});

test("the checks say how far HEAD is from the commit the site runs (#174)", async () => {
  const dir = clone();
  const prev = git(dir, "rev-parse", "--short=7", "HEAD~2").trim();
  const head = git(dir, "rev-parse", "--short=7", "HEAD").trim();
  const after = await run({ running: prev }, ["--dry-run"]);
  assert.equal(after.code, 0, after.text);
  assert.match(after.text, new RegExp(`HEAD is 2 commits after what the site runs \\(${prev}\\)\\.`));
  const same = await run({ running: head }, ["--dry-run"]);
  assert.match(same.text, new RegExp(`HEAD is the commit the site runs \\(${head}\\): this deploy sends it again\\.`));
  const unknown = await run({ running: "abcdef0" }, ["--dry-run"]);
  assert.match(unknown.text, /The commit the site runs \(abcdef0\) is not in this clone's history/);
  // An answer that is not a commit's hex digits never reaches git.
  for (const odd of ["--output=x", "0ld0000"]) {
    const seen = await run({ running: odd }, ["--dry-run"]);
    assert.equal(seen.code, 0, seen.text);
    assert.doesNotMatch(seen.text, /HEAD is|not in this clone's history/);
  }
});

test("the wait for the app's backup says where it stands every 15 seconds", async () => {
  // The app takes the request after 90 s and backs up for 60 s: minutes before "4. Deploying".
  const { code, w, text } = await run({ pickupAfter: 90_000, backupTakes: 60_000 });
  assert.equal(code, 0, text);
  const from = w.said.findIndex((s) => s.line.includes("Asked the running app for a backup"));
  const to = w.said.findIndex((s) => s.line.includes("The app stored calories-"));
  assert.ok(from >= 0 && to > from, text);
  for (let i = from + 1; i <= to; i++) {
    const gap = w.said[i].at - w.said[i - 1].at;
    assert.ok(gap <= 20_000, `${Math.round(gap / 1000)} s without a line before: ${w.said[i].line}`);
  }
  assert.match(text, /\d+ s: the app has not taken the request yet\./);
  assert.match(text, /\d+ s: the app is still backing up\./);
});

test("a slow answer from the backups container is named by its address, never with a query", async () => {
  // From the app's answer on, every answer from the storage account takes 90 s: the heartbeat runs
  // during the copy too, and says which address it waits on.
  const { code, text } = await run({
    backupAnswer: (w, answer) => {
      w.slowBlob = 90_000;
      return answer;
    },
  });
  assert.equal(code, 0, text);
  const beat = /still waiting for the copy\. Waiting \d+ s for (blob\.test\/backups\/calories-[^ ]+\.db) to answer\. The latest, at [^:]+:\d\d:\d\dZ: confirming calories-[^ ]+\.db in the backups container and downloading it/.exec(text);
  assert.ok(beat, text);
  assert.doesNotMatch(beat[1], /[?&=]/);
});

test("a quoted verdict carries the time it was reached, not the ages it was written with", async () => {
  // Kudu's list answers 502 from 15 s to 3 minutes into the build: the heartbeat quotes the last
  // verdict, "building; last log line N s ago", which would read as current a minute later.
  const { w } = await run({ onTaken: (w, b) => (w.kuduDown = [b.received + 15_000, b.received + 180_000]) });
  const beats = w.said.filter((s) => /still watching/.test(s.line));
  assert.ok(beats.some((s) => /The latest, at .*: building: Running oryx build\.\.\.$/.test(s.line)), beats.map((s) => s.line).join("\n"));
  for (const s of beats) assert.doesNotMatch(s.line, /The latest, at .* ago/);
});

test("a token goes only to Kudu's own host and Resource Manager, never to a look-alike address", async () => {
  const evil = "https://kudu.test.example.org";
  const { code, w, text } = await run({ detailsHost: evil });
  assert.equal(code, 0, text);
  assert.ok(!w.requests.some((r) => r.includes(evil)), "the look-alike host was asked");
});

test("a token inside an error message is blanked out", async () => {
  const dir = clone();
  const w = world(dir);
  const leak = "secret-token-for-https://management.azure.com-0123456789";
  const code = await deploy([], w.io({
    az: async (args) => {
      if (args[1] === "get-access-token") return `secret-token-for-${args[3]}-0123456789`;
      throw new Error(`az account show failed: Bearer ${leak} was refused`);
    },
  }));
  const text = w.out.join("\n");
  assert.equal(code, 1, text);
  assert.ok(!text.includes(leak), text);
  assert.match(text, /Bearer \[redacted\] was refused/);
});

test("when the copies folder cannot be made private, no copy is written and nothing is sent", async () => {
  const dir = clone();
  const w = world(dir);
  const code = await deploy([], w.io({ secureFolder: () => ({ ok: false, text: "icacls failed" }) }));
  const text = w.out.join("\n");
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.deepEqual(asked(w), [], "the app was asked for a backup that would go nowhere private");
  assert.ok(!w.requests.some((r) => r.endsWith("/api/vfs/data/calories.db")), "the database was downloaded");
  assert.match(text, /open to this account alone \(icacls failed\)/);
});

test("a copy that cannot be confirmed private once written is deleted, and nothing is sent", async () => {
  const dir = clone();
  const w = world(dir);
  let calls = 0;
  const code = await deploy([], w.io({ secureFolder: (d) => (++calls === 1 ? secureFolder(d) : { ok: false, text: "a copy has other entries" }) }));
  const text = w.out.join("\n");
  assert.equal(code, 1, text);
  assert.deepEqual(sends(w), []);
  assert.deepEqual(fs.readdirSync(w.copies), []);
  assert.match(text, /could not be confirmed open to this account alone/);
});

test("the copies folder and each copy in it are open to this account only", () => {
  const dir = path.join(tmp, "private");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "calories-2026-12-01T10-00-00Z-before-abcdef1.db"), "hashes");
  assert.deepEqual(secureFolder(dir), { ok: true, text: "" });
  if (process.platform === "win32") {
    for (const p of [dir, path.join(dir, "calories-2026-12-01T10-00-00Z-before-abcdef1.db")]) {
      const shown = spawnSync("icacls", [p], { encoding: "utf8" }).stdout;
      assert.doesNotMatch(shown, /Authenticated Users|Everyone|BUILTIN|SYSTEM/, shown);
    }
  } else {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(dir, "calories-2026-12-01T10-00-00Z-before-abcdef1.db")).mode & 0o777, 0o600);
  }
});

test("copies live in this account's own folder, outside every repo", () => {
  assert.equal(defaultCopiesDir({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Local\\snapandlog\\deploy-backups");
  assert.equal(defaultCopiesDir({}, "win32", "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Local\\snapandlog\\deploy-backups");
  assert.equal(defaultCopiesDir({ XDG_STATE_HOME: "/home/a/state" }, "linux", "/home/a"), "/home/a/state/snapandlog/deploy-backups");
  assert.equal(defaultCopiesDir({}, "darwin", "/Users/a"), "/Users/a/.local/state/snapandlog/deploy-backups");
});

test("a slow answer on an address with a query is printed without the query (#177)", async () => {
  // The zip's POST goes to /api/publish?type=zip&async=true&clean=false and takes 90 s to be
  // answered: the heartbeat names the address, and the query stays out of it.
  const { code, text } = await run({ slowPublish: 90_000 });
  assert.equal(code, 0, text);
  const beat = /still watching\. Waiting \d+ s for (kudu\.test\/api\/publish\S*) to answer\./.exec(text);
  assert.ok(beat, text);
  assert.equal(beat[1], "kudu.test/api/publish");
});

test("step 2's last status is not quoted by step 4's heartbeat (#177)", async () => {
  // Kudu's first answers in step 4 take 90 s each. Step 2 ended on "confirming ... and downloading
  // it"; the heartbeat in step 4 must say nothing of it.
  const { code, w, text } = await run({
    onSay: (w, line) => {
      if (line.includes("4. Deploying")) w.slow = [w.now(), w.now() + 5 * MINUTE, 90_000];
    },
  });
  assert.equal(code, 0, text);
  const from = w.said.findIndex((s) => s.line.includes("4. Deploying"));
  const beats = w.said.slice(from).filter((s) => /still watching/.test(s.line));
  assert.ok(beats.some((s) => /Waiting \d+ s for/.test(s.line)), "no heartbeat waited on Kudu's slow answer");
  for (const s of beats.filter((b) => b.at < w.slow[0] + 90_000)) assert.doesNotMatch(s.line, /confirming|downloading|waiting for the app/);
});

// Ctrl-C during step 2, after the request file was written and before the app's answer (#177).
async function stopDuringBackup(opts, when = /has not taken the request yet/) {
  const dir = clone();
  let stop;
  let exitCode;
  let stopped;
  const w = world(dir, {
    ...opts,
    onSay: (_w, line) => {
      if (!stopped && when.test(line)) stopped = stop();
    },
  });
  const base = w.io().sleep;
  const io = w.io({
    onStop: (h) => ((stop = h), () => {}),
    exit: (c) => (exitCode = c),
    // After the exit the run would go on to its own refusal; it is left hanging, as the real process ends.
    sleep: (ms) => (exitCode === undefined ? base(ms) : new Promise(() => {})),
  });
  deploy([], io); // never awaited: the stop ends the real process
  for (let i = 0; i < 400 && exitCode === undefined; i++) await new Promise((r) => setTimeout(r, 5));
  return { w, dir, exitCode, text: w.out.join("\n") };
}

test("Ctrl-C while the app has not taken the backup request removes the request file (#177)", async () => {
  const { w, dir, exitCode, text } = await stopDuringBackup({ neverPickup: true });
  assert.equal(exitCode, 130, text);
  assert.equal(w.withdrawn?.length, 1, "the request file was not deleted");
  assert.equal(w.posts.length, 0);
  assert.match(text, /Stopped \(exit 130\)\. Nothing was sent\.\nThe backup request was removed from the app's folder/);
  assert.ok(!fs.existsSync(path.join(dir, ".git", "snapandlog-deploy.lock")), "the lock was left behind");
});

for (const [how, wording] of [["500", /could not be removed \(Kudu answered 500\)/], ["throw", /could not be removed \(connection reset\)/]]) {
  test(`Ctrl-C with the request file's deletion failing (${how}) still exits 130 and releases the lock (#177)`, async () => {
    const { w, dir, exitCode, text } = await stopDuringBackup({ neverPickup: true, deleteFails: how });
    assert.equal(exitCode, 130, text);
    assert.deepEqual(w.withdrawn ?? [], []);
    assert.match(text, wording);
    assert.match(text, /one extra backup/);
    assert.ok(!fs.existsSync(path.join(dir, ".git", "snapandlog-deploy.lock")), "the lock was left behind");
  });
}

test("Ctrl-C after the app took the backup request leaves it and says an extra backup may be made (#177)", async () => {
  const { w, exitCode, text } = await stopDuringBackup({ backupTakes: 5 * MINUTE }, /is still backing up/);
  assert.equal(exitCode, 130, text);
  assert.deepEqual(w.withdrawn ?? [], [], "a request the app took was deleted");
  assert.match(text, /already taken the backup request, so it may make one extra backup/);
});

// #180: Ctrl-C while the request file's PUT is in flight.
test("Ctrl-C while the request file's PUT is in flight asks Kudu to delete it and says honestly what it knows (#180)", async () => {
  const dir = clone();
  let stop;
  let exitCode;
  const w = world(dir, { onPut: () => void stop(), putLandsAfter: 40 });
  const io = w.io({ onStop: (h) => ((stop = h), () => {}), exit: (c) => (exitCode = c), sleep: () => new Promise(() => {}) });
  deploy([], io);
  for (let i = 0; i < 400 && exitCode === undefined; i++) await new Promise((r) => setTimeout(r, 5));
  const text = w.out.join("\n");
  assert.equal(exitCode, 130, text);
  assert.ok(w.requests.some((r) => r.startsWith("DELETE ") && r.includes("/backup-requests/deploy-")), "no DELETE was sent for a PUT in flight: " + w.requests.join(" | "));
  assert.match(text, /may never have reached the app's folder/);
  assert.doesNotMatch(text, /was removed from the app's folder/);
});

// #180: a stop that has begun ends in 130, whatever the main flow reaches meanwhile.
test("a refusal reached while the stop's cleanup is running still ends in 130 (#180)", async () => {
  const dir = clone();
  let stop;
  let stopped;
  const exits = [];
  const w = world(dir, {
    neverPickup: true,
    deleteSlow: 80, // the stop's DELETE is slow; the main flow's own refusal comes first
    onSay: (_w, line) => {
      if (!stopped && /has not taken the request yet/.test(line)) stopped = stop();
    },
  });
  const io = w.io({ onStop: (h) => ((stop = h), () => {}), exit: (c) => exits.push(c) });
  const code = await deploy([], io);
  assert.equal(code, 130, w.out.join("\n"));
  await stopped;
  assert.deepEqual(exits, [130]);
  assert.doesNotMatch(w.out.join("\n"), /Refused\. Nothing was sent/);
});

test("Ctrl-C says at once that it is removing the request, before the DELETE answers (#180)", async () => {
  const { w, exitCode, text } = await stopDuringBackup({ neverPickup: true, deleteSlow: 60 });
  assert.equal(exitCode, 130, text);
  assert.match(w.textAtDelete, /Stopping: removing the backup request/);
});

// The reviewer's order: Ctrl-C at the "has not taken the request yet" line, the app takes the request
// about a second later and answers, and the stop's DELETE is slow, so the main flow runs on meanwhile.
const STOP_THEN_ANSWER = { pickupAfter: 16_000, backupTakes: 1_000, deleteSlow: 150 };

test("after Ctrl-C nothing new is sent to the host, even when the app answers during the cleanup (#180)", async () => {
  const { w, exitCode, text } = await stopDuringBackup(STOP_THEN_ANSWER);
  assert.equal(exitCode, 130, text);
  assert.equal(w.posts.length, 0, "a zip was sent after Ctrl-C");
  assert.deepEqual(w.deletes, [], "a file was pruned after Ctrl-C");
  assert.deepEqual(w.asked, [w.asked[0]], "a second backup request was written");
  assert.match(text, /Stopped \(exit 130\)\. Nothing was sent\./);
});

test("a 401 retry of the zip's POST is not sent when the stop began while the fresh token was fetched (#180)", async () => {
  const dir = clone();
  let stop;
  let exitCode;
  const w = world(dir, { answer: (k) => (k === 1 ? 401 : 0) });
  const base = w.io().az;
  const io = w.io({
    onStop: (h) => ((stop = h), () => {}),
    exit: (c) => (exitCode = c),
    // The first POST has been answered 401: the retry asks for a fresh token, and Ctrl-C comes meanwhile.
    az: async (args) => {
      if (args[1] === "get-access-token" && w.posts.length === 1 && !w.stoppedAtToken) {
        w.stoppedAtToken = true;
        void stop();
      }
      return base(args);
    },
  });
  deploy([], io); // never awaited: the stop ends the real process
  for (let i = 0; i < 400 && exitCode === undefined; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(w.stoppedAtToken, "the retry never asked for a fresh token: " + w.out.join("\n"));
  assert.equal(exitCode, 130, w.out.join("\n"));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(w.posts.length, 1, "the zip was sent again after Ctrl-C");
});

test("deploy() itself returns 130 when the main flow is frozen at a call the stop will not allow (#180)", async () => {
  const dir = clone();
  let stop;
  let stopped;
  const exits = [];
  const w = world(dir, {
    onSay: (_w, line) => {
      if (!stopped && /Waiting \d+ s, so that the activity log/.test(line)) stopped = stop(); // just before the zip is sent
    },
  });
  const io = w.io({ onStop: (h) => ((stop = h), () => {}), exit: (c) => exits.push(c) });
  let guard;
  const code = await Promise.race([
    deploy([], io),
    new Promise((r) => { guard = setTimeout(() => r("deploy() did not return"), 5000); }),
  ]);
  clearTimeout(guard);
  assert.equal(code, 130, w.out.join("\n"));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(w.posts.length, 0, "a zip was sent after Ctrl-C");
  assert.match(w.out.join("\n"), /Stopped \(exit 130\)\. Nothing was sent\./);
});

test("the stop's DELETE answering 404 after the main flow dropped the request does not throw (#180)", async () => {
  // deleteAfterAnswer makes the order certain: the 404 comes only after the main flow set request to null.
  const { exitCode, text } = await stopDuringBackup({ ...STOP_THEN_ANSWER, deleteAfterAnswer: true });
  assert.equal(exitCode, 130, text);
  assert.doesNotMatch(text, /Cannot read properties|TypeError/);
  assert.match(text, /backup request was already gone/);
});


// #186, #197: after Ctrl-C the local copy work stops too: no rename, no pruning of older copies, no
// unfinished copy left. A stop lands at one of six points of a copy, on the app's backup and on --byte-copy.
const OLD_COPIES = ["calories-2026-11-01T00-00-00Z-before-aaaaaaa.db", "calories-2026-11-02T00-00-00Z-before-bbbbbbb.db", "calories-2026-11-03T00-00-00Z-before-ccccccc.db"];
const STALE = "calories-2026-11-04T00-00-00Z-before-ddddddd.db.partial"; // an unfinished copy an earlier run left

/**
 * After a stop the main flow is abandoned, not ended: nothing says when it has run out of things to
 * do. So the test waits for two things, and both are needed. First, the event loop goes round until
 * the folder, the output and the fake have stayed as they are for many turns in a row: a count of
 * turns, which finishes at once when nothing is going on (about 2 ms), and does not by itself cover
 * work that waits on a timer or on the disk (a stray file written 80 ms after the stop was not
 * caught by the turns alone). So, second, the same things must also stay as they are for a quiet
 * real-time period (150 ms). The wait has a bound (10 s), so a flow that never goes quiet fails the
 * test instead of hanging it.
 */
async function settle(w) {
  const snapshot = () => JSON.stringify([fs.readdirSync(w.copies).sort(), w.out.length, w.bodyEnded ?? null]);
  const started = Date.now();
  let same = 0;
  let last = "";
  let changedAt = Date.now();
  for (;;) {
    await new Promise((r) => setImmediate(r));
    const now = snapshot();
    if (now !== last) { same = 0; changedAt = Date.now(); } else same++;
    last = now;
    if (same >= 300 && Date.now() - changedAt >= 150) return;
    if (Date.now() - started > 10_000) throw new Error("the run did not settle in 10 s: " + last);
  }
}

/**
 * Runs a deploy with a Ctrl-C landing `when`: "ready" (as step 2 begins, before the copies folder is
 * made ready), "before" (the download is asked for, before it is written), "mid" (the reader asks
 * for the second half), "last" (the reader asks again after the last half), "built" (just after the
 * write stream is built, before its file is open: the window of #197), "checked" (the download has
 * ended, before the copy is checked and kept). argv: [] is the app's backup, ["--byte-copy"] the
 * file's bytes. extra: more options for the fake; extra.holdTimers: every timer set from the stop
 * until the exit is kept in w.held, { ms, cleared }, and never fires. w.exitMs: the time from the
 * stop to the exit.
 */
async function stopDuringCopy(when, argv = [], extra = {}) {
  const dir = clone();
  let stop;
  let exitCode;
  const opts = { ...extra };
  const w = world(dir, opts);
  w.open = 0; // write streams on a .partial copy that are not closed yet
  w.afterStop = []; // what the flow still did to the copies after the stop
  fs.mkdirSync(w.copies, { recursive: true });
  for (const n of OLD_COPIES) fs.writeFileSync(path.join(w.copies, n), `old ${n}`);
  if (when === "ready") fs.writeFileSync(path.join(w.copies, STALE), "unfinished"); // only a run that gets past the gate deletes it
  const before = fs.readdirSync(w.copies).sort();
  const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;
  const letTimersGo = () => Object.assign(globalThis, { setTimeout: realSetTimeout, clearTimeout: realClearTimeout });
  w.held = [];
  function holdTimers() {
    globalThis.setTimeout = (_fn, ms) => {
      const timer = { ms, cleared: false };
      w.held.push(timer);
      return timer;
    };
    globalThis.clearTimeout = (timer) => {
      if (w.held.includes(timer)) timer.cleared = true;
      else realClearTimeout(timer);
    };
  }
  const trigger = () => {
    if (w.stopped) return;
    w.stopped = true;
    w.openAtStop = w.open;
    w.stoppedAt = performance.now();
    if (extra.holdTimers) holdTimers();
    void stop();
  };
  if (when === "ready") opts.onSay = (_w, line) => { if (line.includes("Copies are kept in")) trigger(); };
  if (when === "before") opts.onDownload = trigger;
  if (when === "mid") opts.midDownload = trigger;
  if (when === "last") opts.afterLastChunk = trigger;
  const { createWriteStream, statSync, renameSync, rmSync } = fs;
  const spy = (what) => { if (w.stopped) w.afterStop.push(what); };
  fs.createWriteStream = (...a) => {
    spy("createWriteStream");
    const stream = createWriteStream(...a);
    if (String(a[0]).endsWith(".partial")) {
      w.open++;
      stream.on("close", () => w.open--);
      if (when === "built") trigger(); // the stream is built; its open has not completed
    }
    return stream;
  };
  fs.statSync = (...a) => {
    const partial = String(a[0]).endsWith(".partial");
    if (when === "checked" && !w.stopped && partial) trigger(); // the call that follows the download
    else if (partial) spy("statSync of the copy");
    return statSync(...a);
  };
  fs.renameSync = (...a) => { spy("renameSync"); return renameSync(...a); };
  fs.rmSync = (...a) => {
    // Deleting the unfinished copy is what a stop does; deleting anything else in the folder is pruning.
    if (!String(a[0]).endsWith(".partial") && String(a[0]).startsWith(w.copies)) spy("rmSync of " + path.basename(String(a[0])));
    if (w.stopped && String(a[0]).endsWith(".partial")) w.firstCopyDeleteAt ??= w.out.length; // how much had been said when the stop first deleted the copy
    return rmSync(...a);
  };
  try {
    const base = w.io().sleep;
    const io = w.io({
      onStop: (h) => ((stop = h), () => {}),
      exit: (c) => { w.exitMs = performance.now() - w.stoppedAt; exitCode = c; w.openAtExit = w.open; letTimersGo(); },
      sleep: (ms) => (exitCode === undefined ? base(ms) : new Promise(() => {})),
    });
    // The run ends by itself once the stop's cleanup has; this guard only turns a hang into a failure.
    let guard;
    const code = await Promise.race([deploy(argv, io), new Promise((_, rej) => { guard = setTimeout(() => rej(new Error("the run did not end after the stop")), 60_000); })]);
    clearTimeout(guard);
    await settle(w);
    return { w, before, text: w.out.join("\n"), exitCode, code };
  } finally {
    letTimersGo();
    fs.createWriteStream = createWriteStream;
    fs.statSync = statSync;
    fs.renameSync = renameSync;
    fs.rmSync = rmSync;
  }
}

function assertCopiesUntouched({ w, before, text, exitCode, code }) {
  assert.ok(w.stopped, "the stop never came at that point: " + text);
  assert.equal(exitCode, 130, text);
  assert.equal(code, 130, text);
  assert.equal(w.openAtExit, 0, "the stop ended the run while the copy's file was still open (or about to be)");
  assert.deepEqual(fs.readdirSync(w.copies).sort(), before, text);
  for (const n of OLD_COPIES) assert.equal(fs.readFileSync(path.join(w.copies, n), "utf8"), `old ${n}`);
  assert.doesNotMatch(text, /Deleted \d+ older cop|integrity_check ok/);
  assert.equal(w.posts.length, 0);
}

// Whether a download was running when the stop came: a write stream was open then.
const DOWNLOADING = { ready: false, before: false, mid: true, last: true, built: true, checked: false };
for (const argv of [[], ["--byte-copy"]]) {
  for (const when of Object.keys(DOWNLOADING)) {
    test(`Ctrl-C at "${when}" of the copy${argv.length ? " (--byte-copy)" : ""} leaves the copies folder as it was, and the flow does nothing more to it (#186, #197)`, async () => {
      const r = await stopDuringCopy(when, argv);
      assertCopiesUntouched(r);
      assert.equal(r.w.openAtStop > 0, DOWNLOADING[when], `a download was ${DOWNLOADING[when] ? "" : "not "}expected to be running at the stop (open streams: ${r.w.openAtStop})`);
      // The flow, which a stop abandons, does nothing more to the copies after it: no new stream, no
      // rename into place, no pruning, no look at the copy (the stop's own delete of the .partial aside).
      assert.deepEqual(r.w.afterStop, [], r.text);
      // With a copy being written, the stop deletes it before anything else (cleanUp), not only after
      // the streams have closed: the delete comes before the line that says the stop has begun.
      if (DOWNLOADING[when]) assert.equal(r.w.firstCopyDeleteAt, r.w.out.findIndex((l) => l.includes("Stopping")), r.text);
    });
  }
}

// Whoever presses Ctrl-C while a copy is downloading gets the download closed, the unfinished copy
// deleted and exit 130 at once, not after the stop's 3 s bound on its wait for the streams. The
// stop's abort is what does that for a download that does not end by itself: without it the wait runs
// out its bound and the run exits with the copy's file still open. Two checks, since each misses
// something:
// - Every global setTimeout set from the stop to the exit is held back and never fires. So a stop that
//   needs the bound, or waits for any other such timer however short, never exits, and the guard in
//   stopDuringCopy fails the test. The bound must be the only one set, and be cleared.
// - Any other wait (another kind of timer, a blocked thread, an abort that comes late) is seen only by
//   the clock: the time from the stop to the call of exit must be under STOP_BOUND_MS. One that adds
//   less than that passes. The git and icacls processes the run starts before the stop are not in it.
// The bound: on 2026-12-24, on Windows with Node 22.23.5 under heavy load (three runs of this file at a
// time beside four loops of the backup and photo-store tests, the processor at 100% when looked at),
// 72 stops in 36 runs took 3 ms in the middle and 544 ms at worst. A wait as long as the stop's own
// bound takes 3 s.
const STOP_BOUND_MS = 2000;
for (const argv of [[], ["--byte-copy"]]) {
  test(`Ctrl-C while a download that never ends is running closes it and exits 130 at once${argv.length ? " (--byte-copy)" : ""} (#197)`, async (t) => {
    const r = await stopDuringCopy("mid", argv, { neverEnds: true, afterLastChunk: () => {}, holdTimers: true });
    assertCopiesUntouched(r);
    assert.ok(r.w.openAtStop > 0);
    t.diagnostic(`Ctrl-C to exit: ${r.w.exitMs.toFixed(1)} ms`);
    assert.deepEqual(r.w.held, [{ ms: 3000, cleared: true }], "the stop set one timer, the 3 s bound on its wait, and cleared it unfired");
    assert.ok(r.w.exitMs < STOP_BOUND_MS, `the stop took ${r.w.exitMs.toFixed(0)} ms to exit (bound ${STOP_BOUND_MS} ms)`);
  });
}

// An answer whose body fails after its status and headers have come: nothing of it, or `first`
// bytes and then the failure.
const failedBody = (res, error, first) => new Response(new ReadableStream({
  start(c) { if (!first) c.error(error); },
  pull(c) {
    if (first) { c.enqueue(new Uint8Array(first)); first = null; } else c.error(error);
  },
}), { status: res.status, headers: res.headers });

/** run() options under which change(res) replaces each answer that `match` picks. */
const answering = (match, change, opts = {}) => ({
  ...opts,
  before: (dir, w) => {
    const real = w.fetch;
    let seen = 0;
    w.fetch = async (url, init = {}) => {
      const res = await real(url, init);
      const u = new URL(url);
      return match({ method: init.method ?? "GET", origin: u.origin, path: decodeURIComponent(u.pathname), url: u }, () => ++seen, w) ? change(res) : res;
    };
  },
});

const HOW = [[timedOut, "The operation was aborted due to timeout"], [droppedConnection, "terminated: UND_ERR_SOCKET"]];
const isDatabase = (q) => q.path === "/api/vfs/data/calories.db";
const isBlob = (q) => q.method === "GET" && q.origin === BLOB && q.path.startsWith("/backups/");
const isApp = (q) => q.origin === ARM && q.path.endsWith("/sites/snapandlog");
const isList = (q) => q.path === "/api/deployments";

/** A run that ended before the send in one line of the script's own: exit 1, and the line that says so. */
function assertRefused({ code, w, text }, said) {
  assert.equal(code, 1, text);
  assert.equal(w.posts.length, 0);
  assert.ok(text.includes(`\nRefused. Nothing was sent:\n  - ${said}`), text);
  assert.doesNotMatch(text, /\n\s+at |(TypeError|SyntaxError|TimeoutError)/, text);
}

test("--byte-copy: a database download that stalls or is cut off ends as Kudu not answering", async () => {
  for (const [make, error] of HOW) {
    const got = await run(answering(isDatabase, (res) => failedBody(res, make(), [1, 2, 3])), ["--byte-copy"]);
    assertRefused(got, `Kudu is not answering: kudu.test/api/vfs/data/calories.db gave no answer in 0 s (${error}). The site answers 200.`);
  }
});

test("a backup download from storage that stalls or is cut off is said of storage, with the copy advice", async () => {
  for (const [make, error] of HOW) {
    const got = await run(answering(isBlob, (res) => failedBody(res, make(), [1, 2, 3])));
    assertRefused(got, "The download of calories-");
    assert.ok(got.text.includes(`.db from the backups container did not finish (${error}). To deploy all the same, pass --byte-copy`), got.text);
    assert.doesNotMatch(got.text, /Kudu is not answering/);
  }
});

test("a Resource Manager answer whose body stalls or is cut off is said in one line, not of Kudu", async () => {
  for (const [make, error] of HOW) {
    const got = await run(answering(isApp, (res) => failedBody(res, make())));
    assertRefused(got, `arm.test/…/snapandlog answered, but its body did not come whole (${error}).`);
    assert.doesNotMatch(got.text, /Kudu is not answering/);
  }
});

test("an answer that is not JSON, outside the wait for the backup, is said in one line", async () => {
  const html = (res) => new Response("<html>", { status: res.status, headers: res.headers });
  for (const [match, where] of [[isList, "kudu.test/api/deployments"], [isApp, "arm.test/…/snapandlog"]]) {
    const got = await run(answering(match, html));
    assertRefused(got, `${where} answered with a body that is not JSON.`);
    assert.doesNotMatch(got.text, /Kudu is not answering/);
  }
});

test("a connection that drops while the clock is read is Kudu not answering", async () => {
  // The second read of the deployments list is the one the clock is taken from.
  const got = await run(answering((q, count) => isList(q) && count() === 2, (res) => failedBody(res, droppedConnection())));
  assertRefused(got, "Kudu is not answering: kudu.test/api/deployments gave no answer in 0 s (terminated: UND_ERR_SOCKET). The site answers 200.");
});

test("a fault on this machine under an answer's body is not reported as Kudu not answering", async () => {
  const down = () => new TypeError("terminated", { cause: Object.assign(new Error("read ENETDOWN"), { code: "ENETDOWN" }) });
  const got = await run({ answerBody: down });
  assertRefused(got, "This machine could not reach Kudu: kudu.test/api/vfs/data/backup-requests/");
  assert.ok(got.text.includes(".json failed with terminated (ENETDOWN: read ENETDOWN). "), got.text);
  assert.doesNotMatch(got.text, /Kudu is not answering/);
});

test("an answer body cut off mid-build leaves the heartbeat saying since when Kudu has not answered", async () => {
  let from = Infinity;
  const { code, text } = await run(answering(
    (q, count, w) => isList(q) && w.now() >= from && w.now() < from + 3 * MINUTE,
    (res) => failedBody(res, droppedConnection()),
    { restartAfter: 5 * MINUTE, onTaken: (w, b) => (from = b.received + 15_000) },
  ));
  assert.equal(code, 0, text);
  assert.match(text, /still watching\. Kudu has not answered properly since .* \(no answer: terminated: UND_ERR_SOCKET\)/);
});

test("an error answer whose own body is cut off is still reported by its status", async () => {
  const cut = (status) => () => failedBody({ status, headers: new Headers() }, droppedConnection());
  const cases = [
    [isList, 502, [], "Kudu is not answering: kudu.test/api/deployments answered 502 after 0 s."],
    [isApp, 403, [], "arm.test/…/snapandlog answered 403"],
    [(q) => q.method === "PUT", 403, [], "Kudu answered 403 when asked to write the backup request."],
    [isBlob, 403, [], "The backups container answered 403 when asked for calories-"],
    [isDatabase, 404, ["--byte-copy"], "Kudu answered 404 when asked for the database."],
    [(q) => q.path.endsWith(".json") && q.path.includes("backup-requests"), 404, [], "The app answered the backup request, but its answer could not be read in 10 minutes: Kudu answered 404 when asked for it."],
  ];
  for (const [match, status, argv, said] of cases) assertRefused(await run(answering(match, cut(status)), argv), said);
});

test("a 401 whose body is cut off is asked again with a new token", async () => {
  const cut = () => failedBody({ status: 401, headers: new Headers() }, droppedConnection());
  const { code, text } = await run(answering((q, count) => isApp(q) && count() === 1, cut));
  assert.equal(code, 0, text);
});

test("a 401 to the zip whose body is cut off is not sent again at once: the deployments list decides", async () => {
  const cut = () => failedBody({ status: 401, headers: new Headers() }, droppedConnection());
  const { text } = await run(answering((q, count) => q.path === "/api/publish" && count() === 1, cut));
  assert.match(text, /Kudu answered nothing \(terminated\)\./);
});

test("an error that is not a body failing to come is not said to be one", async () => {
  const other = () => new Error("something else went wrong");
  for (const [match, argv] of [[isBlob, []], [isDatabase, ["--byte-copy"]]]) {
    const { code, text } = await run(answering(match, (res) => failedBody(res, other(), [1, 2, 3])), argv);
    assert.equal(code, 1, text);
    assert.match(text, /Refused\. Nothing was sent:\n {2}- Error: something else went wrong\n\s+at /);
  }
});

test("after the send, a Resource Manager body that is cut off is printed in the words it was before", async () => {
  const { code, text } = await run(answering(
    (q, count, w) => isApp(q) && w.out.some((l) => l.includes("Sending it once more")) && count() === 1,
    (res) => failedBody(res, droppedConnection()),
    { builds: (k) => ({ ms: 60_000, outcome: k === 1 ? "fail" : "ok" }) },
  ));
  assert.equal(code, 0, text);
  assert.match(text, /  Waiting for Kudu and Azure to answer \(terminated\)\./);
});

test("an error status on the clock read is reported as that status when its body is cut off too", async () => {
  const cut = (status) => () => failedBody({ status, headers: new Headers() }, droppedConnection());
  const cases = [
    [404, "kudu.test/api/deployments answered 404"],
    [502, "Kudu is not answering: kudu.test/api/deployments answered 502 after 0 s."],
  ];
  for (const [status, said] of cases) {
    // The second read of the deployments list is the one the clock is taken from.
    const got = await run(answering((q, count) => isList(q) && count() === 2, cut(status)));
    assertRefused(got, said);
    assert.doesNotMatch(got.text, /gave no answer/);
  }
});

/** run() options under which each request `match` picks gets no answer: fetch itself throws. */
const unanswered = (match, make) => ({
  before: (dir, w) => {
    const real = w.fetch;
    w.fetch = async (url, init = {}) => {
      const u = new URL(url);
      if (match({ method: init.method ?? "GET", origin: u.origin, path: decodeURIComponent(u.pathname) })) throw make();
      return real(url, init);
    };
  },
});
const failedFetch = (code, message) => () => new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });
const isActivity = (q) => q.path.endsWith("/eventtypes/management/values");
const isBlobHead = (q) => q.method === "HEAD" && q.origin === BLOB;

test("a request to Resource Manager or the backups container that gets no answer is said in one line", async () => {
  const reset = failedFetch("ECONNRESET", "read ECONNRESET");
  const cases = [
    [isApp, "arm.test/…/snapandlog", ""],
    [isActivity, "arm.test/…/values", ""],
    [isBlobHead, "blob.test/backups/calories-", " To deploy all the same, pass --byte-copy"],
    [isBlob, "blob.test/backups/calories-", " To deploy all the same, pass --byte-copy"],
  ];
  for (const [match, where, advice] of cases) {
    const got = await run(unanswered(match, reset));
    assertRefused(got, where);
    assert.ok(got.text.includes(` gave no answer in 0 s (fetch failed: ECONNRESET).${advice}`), got.text);
    assert.doesNotMatch(got.text, /Kudu is not answering|This machine could not reach/);
    if (!advice) assert.doesNotMatch(got.text, /--byte-copy/);
  }
});

test("a container listing that gets no answer is said in the words it was before", async () => {
  const got = await run(unanswered((q) => q.origin === BLOB && q.path === "/backups", failedFetch("ECONNRESET", "read ECONNRESET")));
  assert.equal(got.code, 1, got.text);
  assert.match(got.text, /- The backups container could not be read \(fetch failed\)\./);
});

test("a request to Resource Manager that fails because of this machine says so", async () => {
  const got = await run(unanswered(isApp, failedFetch("ENOTFOUND", "getaddrinfo ENOTFOUND arm.test")));
  assertRefused(got, "This machine could not reach arm.test/…/snapandlog: the request failed with fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND arm.test).");
  assert.doesNotMatch(got.text, /gave no answer/);
  const blob = await run(unanswered(isBlobHead, failedFetch("ENOTFOUND", "getaddrinfo ENOTFOUND blob.test")));
  assertRefused(blob, "This machine could not reach blob.test/backups/calories-");
  assert.ok(blob.text.includes("(ENOTFOUND: getaddrinfo ENOTFOUND blob.test). To deploy all the same, pass --byte-copy"), blob.text);
});

test("a request to Resource Manager that times out is said in one line", async () => {
  const got = await run(unanswered(isApp, timedOut));
  assertRefused(got, "arm.test/…/snapandlog gave no answer in 0 s (The operation was aborted due to timeout).");
});

test("a download that cannot be written to disk is said in one line", async (t) => {
  t.mock.method(fs, "createWriteStream", () => new Writable({
    write: (chunk, encoding, done) => done(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write" })),
  }));
  for (const argv of [[], ["--byte-copy"]]) {
    const got = await run({}, argv);
    assertRefused(got, "The copy of the database could not be written in ");
    assert.ok(got.text.includes(" (ENOSPC). Check that disk, then run again."), got.text);
  }
});

test("a 5xx from Resource Manager is said of Resource Manager, not as Kudu not answering", async () => {
  const got = await run({ before: (dir, w) => (w.armFails = true) });
  assertRefused(got, "arm.test/…/snapandlog answered 502");
  assert.ok(got.text.endsWith("answered 502"), got.text);
  assert.doesNotMatch(got.text, /Kudu is not answering/);
  assert.deepEqual(sends(got.w), []);
});

test("an error with no ending of its own, after the zip was sent, ends with exit 2", async () => {
  // The record of the last deploy cannot be written: a folder stands where the file goes.
  const { code, w, text } = await run({ before: (dir) => fs.mkdirSync(path.join(dir, ".git", "snapandlog-last-deploy.json")) });
  assert.equal(code, 2, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /\nStopped by an error after the zip was sent: .*EISDIR/);
  assert.match(text, /\nCheck https:\/\/snapandlog\.com and https:\/\/kudu\.test\/api\/deployments before doing anything else\./);
  assert.doesNotMatch(text, /Nothing was sent|\nDeployed /);
});

test("a zip whose answer is lost after Kudu took it still ends with exit 2", async () => {
  // Kudu takes the zip, and the connection drops before its answer arrives. A later error with no
  // ending of its own (as in the test above) must still be reported as one after the zip was sent.
  const { code, w, text } = await run({
    before: (dir, w) => {
      fs.mkdirSync(path.join(dir, ".git", "snapandlog-last-deploy.json"));
      const real = w.fetch;
      w.fetch = async (url, init) => {
        const res = await real(url, init);
        if (new URL(url).pathname === "/api/publish") throw failedFetch("UND_ERR_SOCKET", "other side closed")();
        return res;
      };
    },
  });
  assert.equal(code, 2, text);
  assert.equal(w.taken, 1, text);
  assert.equal(w.posts.length, 1);
  assert.match(text, /Kudu answered nothing \(fetch failed: UND_ERR_SOCKET/);
  assert.match(text, /\nStopped by an error after the zip was sent: .*EISDIR/);
  assert.doesNotMatch(text, /Nothing was sent|\nDeployed /);
});

test("a request that gets no answer is said to have had none for as long as it was given", async (t) => {
  // The script gives each request its limit through AbortSignal.timeout: keep it by signal.
  const limits = new WeakMap();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    const signal = timeout(ms);
    limits.set(signal, ms);
    return signal;
  });
  // A read of Resource Manager and the download of the backup are given different limits.
  const given = [];
  for (const [match, where] of [[isApp, /arm\.test\/…\/snapandlog/], [isBlob, /blob\.test\/backups\/calories-\S+\.db/]]) {
    let limit;
    const got = await run({
      before: (dir, w) => {
        const real = w.fetch;
        w.fetch = async (url, init = {}) => {
          const u = new URL(url);
          if (!match({ method: init.method ?? "GET", origin: u.origin, path: decodeURIComponent(u.pathname) })) return real(url, init);
          limit = limits.get(init.signal);
          w.advance(w.now() + limit); // the whole limit goes by, then the request is given up
          throw timedOut();
        };
      },
    });
    assert.ok(limit >= 1000, `the request was given no limit of a second or more: ${limit}`);
    given.push(limit);
    assertRefused(got, "");
    assert.match(got.text, new RegExp(`\\n  - ${where.source} gave no answer in ${Math.round(limit / 1000)} s \\(The operation was aborted due to timeout\\)\\.`));
  }
  assert.notEqual(given[0], given[1]);
});
