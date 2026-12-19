import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import express from "express";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader, fakeServingGuesser } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { fakeApple } from "../server/apple.js";
import { openDb } from "../server/db.js";
import { fakeGoogle, fakeGoogleApp } from "../server/google.js";

// The order of the app's router stack, pinned, and the answers to OPTIONS.
//
// Express runs the handlers on the app's one router stack in the order they were registered, and
// this app depends on that order: the security headers and the origin check first, the routes a
// signed-out visitor may use before the sign-in check, the photo and meal readers before the
// general 16 kb one, and the /api 404 and the error handler last (CLAUDE.md, "A request body is
// read only by a route that takes one"). server/app.js was split into one module per area,
// each adding its routes to the same stack from createApp. Such a change only moves code; these
// tests are how it shows that nothing else changed.
//
// The first tests build the app in two configurations (every optional part on, and none), read
// every layer of its stack, and compare them with test/route-order.json:
//   - from the first layer through the general 16 kb reader: exactly, in order;
//   - the layers after the last route (the /api 404 and the error handler): exactly, in order;
//   - the routes between them, which only a signed-in person reaches: as a set. There, an area's
//     routes are interleaved with other areas' today, so moving an area into a module of its own
//     regroups them. A test below shows their order cannot change an answer: no two of them take
//     the same method on a path that both match.
// Those two cannot tell which switch adds which layers: a block put under the wrong one, such as
// Apple's sign-in routes under `if (apple || googleApp)`, is there with every part on and gone with
// none, as it should be. So each switch that changes the stack is also built alone, the rest off
// (ALONE), and compared in the same three parts with "nothing" changed as the fixture's "alone" list
// for that switch says: the layers it adds or takes away, each hunk headed by the place it goes (the
// signed-in routes' hunk names none, as they are compared as a set). Built alone, Google in the app
// would show Apple's routes, and the test fails. A test checks that these changes, together, are
// what "everything" adds to "nothing", so a switch that changes the stack cannot be in "everything"
// and not in ALONE; and another builds the options that change no layer (QUIET), all on, and finds
// the stack of "nothing".
// A route is written as its methods, its path and the names in its chain of handlers; a middleware
// as its mount path and its function's name. Every anonymous function has the name "<anonymous>"
// and every express.json() reader "jsonParser", so each middleware, each handler in a route's chain
// but the last, and each body reader, is also described by what it does: it is run alone, mounted
// where it was, in an app of its own, on each of a fixed list of requests (PROBES), and what it did
// is written after its name. Its position is pinned by the order; this tells apart two that swapped
// places, and survives the code being moved, as its source text or line number would not.
//
// What this cannot see: the code inside a route's last handler. That handler is never run here (it
// would do its work), so only its name is pinned, and every route's own handler here is an arrow
// function named "<anonymous>". So a function that wraps the last handler, and any call made inside
// it, are invisible to these tests, and a move that dropped one would pass them. The wrapper is
// twoAtATime(...), which holds a visitor to two requests at once on the routes that hash a password
// or ask DNS: POST /api/register, /api/login, /api/password/reset and /api/me/email/resend, PUT and
// DELETE /api/me/email, PUT /api/me/name and DELETE /api/me. The calls are such as refuseWhenFull(),
// checkThrottle() and checkHashRoom(). For those the check is the moved-code diff of the pull request,
//   git diff --color-moved=zebra --color-moved-ws=allow-indentation-change
// in which a line moved unchanged is drawn in a move's colours and a changed one as a plain - and +;
// and, for twoAtATime, each wrapped route's test of a third request at once (auth.test.js,
// email.test.js, mail-domain.test.js and account-rename.test.js).
//
// To regenerate the fixture, after a change that is meant to alter the stack (a route added or
// taken away, a middleware changed):
//   UPDATE_ROUTE_ORDER=1 node --test test/route-order.test.js
// and say in the pull request which lines changed and why. A change that only moves code never
// needs this. A move-only pull request that regenerates the fixture is a red flag for its
// reviewer: each changed line of the fixture is a route, a reader or a check that now runs
// differently, and the move is wrong until each is explained.

const FIXTURE = new URL("./route-order.json", import.meta.url);
const UPDATE = "UPDATE_ROUTE_ORDER=1 node --test test/route-order.test.js";
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

// Every optional part on, so that every route createApp can add is pinned, and the security headers
// as on the real site; and none, so that the routes added only with one of them are pinned as
// absent. (index.js's FAKE_ settings only choose which of these objects createApp is given.
// Settings such as openSignup change what a route answers, not which routes there are; so do the
// origin check's secrets, and its refusal, which closes the connection before a probe's body is
// read, is pinned in origin.test.js instead.)
const CONFIGS = {
  everything: {
    google: fakeGoogle, apple: fakeApple, googleApp: fakeGoogleApp, publicUrl: "https://app.example",
    mail: { send: async () => {} }, checkMailDomain: async () => true, secureCookies: true,
  },
  nothing: {},
};

// The switches that change the stack as this test reads it, each built alone: secureCookies adds
// Strict-Transport-Security to what the first layer sets, and the other three add routes. They are
// every option createApp reads where it builds the stack: the `if`s in its own body and in the register
// functions it calls (server/provider-routes.js has those on google, apple and googleApp) are on these, on
// openSignup (which only starts the free AI program) and on a minAppVersion it cannot read (which
// throws), and no layer is added under a `?:` or an `&&`.
const ALONE = ["secureCookies", "google", "apple", "googleApp"];

// Every other option that turns something on, all on at once. Each is read only by a handler, a
// timer, a helper made at start, or (openSignup) the start of the free AI program, never to decide
// which layers there are, and a test below finds their stack exactly the one with none on. Of the
// options in "everything", publicUrl, mail and checkMailDomain are here. createApp's other options
// are values (limits, the clock, familyCode, which build() always gives), or where public/ is
// (publicRoot). There is no admin switch: index.js writes ADMIN_USER_IDS to the database, and the
// admin routes are always there, each asking the account's role. ORIGIN_SECRET without
// ORIGIN_CHECK=report is left out, as above; with it, the check refuses nothing.
const QUIET = {
  publicUrl: CONFIGS.everything.publicUrl, mail: CONFIGS.everything.mail, checkMailDomain: CONFIGS.everything.checkMailDomain,
  openSignup: true, frontEndFromDisk: true, originSecrets: ["x".repeat(32)], originReport: true,
  photoStore: { put: async () => {}, get: async () => null, remove: async () => {} },
  compareAnalyzers: [{ model: "a-model-to-compare", analyze: fakeAnalyzer }], guessServing: fakeServingGuesser,
  deletionRecords: { kick() {} }, backupWarning: () => "a warning", commit: "0123abc",
};

/** The configurations built, by the name each stack is kept under. */
const BUILT = {
  ...CONFIGS,
  ...Object.fromEntries(ALONE.map((name) => [`only ${name}`, { [name]: CONFIGS.everything[name] }])),
  quiet: QUIET,
};

function build(options) {
  return createApp({
    db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null,
    readLabel: fakeLabelReader, familyCode: "pancakes", signupsPerDay: 1000, signupsPerVisitor: 1000, ...options,
  });
}

/**
 * Every layer of the app's router stack, in order, as plain data. This is the only code here that
 * reads the router's internals: `app.router.stack`, and its layers' `route`, `rawPath`, `name`,
 * `handle` and `match()`. They belong to the `router` package that Express 5 runs on and are not
 * its documented interface; `rawPath` and the answer of `match()` changed in router 2.3.0 itself,
 * so an upgrade may change them again. This checks their shape, and checks the routes it read
 * against the public `listRoutes()`, and throws, naming what it found, rather than compare less.
 */
function readStack(app) {
  let version = "of unknown version";
  try {
    const fromExpress = createRequire(createRequire(import.meta.url).resolve("express"));
    version = fromExpress("router/package.json").version;
  } catch {
    // only for the message below
  }
  const broken = (what) =>
    new Error(`The router's internals are not shaped as this test expects (router ${version}): ${what}. Update readStack in test/route-order.test.js.`);
  const stack = app.router?.stack;
  if (!Array.isArray(stack) || !stack.length) throw broken("app.router.stack is not a list of layers");
  const layers = stack.map((layer, i) => {
    if (typeof layer?.handle !== "function" || typeof layer.name !== "string" || typeof layer.match !== "function") {
      throw broken(`layer ${i} has no handle, name or match()`);
    }
    const paths = [layer.rawPath].flat();
    if (!paths.length || !paths.every((p) => typeof p === "string")) throw broken(`layer ${i} has the path ${JSON.stringify(layer.rawPath)}`);
    const matches = (p) => Boolean(layer.match(p));
    // A router mounted with app.use() (there is none today) is not run alone: its routes would do their work.
    const router = !layer.route && Array.isArray(layer.handle.stack);
    if (!layer.route) return { kind: "use", paths, name: layer.name, fn: layer.handle, matches, router };
    const { methods, stack: chain } = layer.route;
    if (!Array.isArray(chain) || !chain.length || typeof methods !== "object" || !Object.keys(methods).length) {
      throw broken(`route layer ${i} (${paths.join(" ")}) has no handlers or no methods`);
    }
    for (const entry of chain) {
      if (typeof entry?.handle !== "function" || typeof entry.name !== "string") throw broken(`a handler of route layer ${i} has no handle or name`);
      if (entry.method !== undefined && !methods[entry.method]) {
        throw broken(`a handler of route layer ${i} (${paths.join(" ")}) is for ${JSON.stringify(entry.method)}, which the route does not list`);
      }
    }
    // Each handler is for the one method it was added with (entry.method), or for every method
    // when it has none (route.all()). app.all() adds its handlers once for each method Node knows,
    // so its route lists them all. A request runs the handlers for its method, in order. A route
    // is written as one chain, the same for each of its methods, and as ALL when it takes them all.
    const own = Object.keys(methods).filter((m) => methods[m] && m !== "_all");
    const runs = (m) => chain.filter((entry) => entry.method === undefined || entry.method === m);
    const chains = [...own.map(runs), ...(methods._all ? [runs(undefined)] : [])];
    if (!chains.length) throw broken(`route layer ${i} (${paths.join(" ")}) takes no method`);
    const same = (a, b) => a.length === b.length && a.every((entry, k) => entry.handle === b[k].handle);
    if (!chains.every((c) => same(c, chains[0]))) {
      const by = own.map((m, k) => `${m.toUpperCase()}: ${chains[k].map((e) => e.name).join(", ")}`).join("; ");
      throw new Error(
        `Route layer ${i} (${paths.join(" ")}) runs different handlers for different methods (${by}${methods._all ? "; and others" : ""}), ` +
          "as app.route(path).get(a).post(b) makes. This test reads a route as one chain of handlers: give each method " +
          "a route of its own (app.get(path, a), app.post(path, b)), or teach readStack in test/route-order.test.js to read it.",
      );
    }
    const every = Boolean(methods._all) || http.METHODS.every((m) => own.includes(m.toLowerCase()));
    const upper = own.map((m) => m.toUpperCase());
    return {
      kind: "route", paths, matches,
      methods: every ? ["ALL"] : upper,
      // As listRoutes() names them, for the check below: HEAD goes without saying beside GET.
      listed: upper.filter((m) => !(m === "HEAD" && upper.includes("GET"))),
      chain: chains[0].map((entry) => ({ name: entry.name, fn: entry.handle })),
    };
  });
  // listRoutes() (router 2.3.0 and later) lists every route, one entry per path, in order, and
  // every mounted router, but no other middleware. If the stack was read wrongly, the routes and
  // routers found here are not those.
  const listed = app.router.listRoutes?.();
  if (!Array.isArray(listed)) throw broken("app.router.listRoutes() is missing");
  const ours = layers
    .filter((l) => l.kind === "route" || l.router)
    .flatMap((l) => l.paths.map((p) => `${p} ${l.router ? "router" : l.listed.join(",")}`));
  const theirs = listed.map(
    (r) => `${r.path} ${r.router ? "router" : (r.methods ?? []).filter((m) => m !== "*" && !(m === "HEAD" && r.methods.includes("GET"))).join(",")}`,
  );
  if (ours.join("\n") !== theirs.join("\n")) {
    throw broken(`the ${ours.length} routes and routers read from the stack are not the ${theirs.length} that listRoutes() lists`);
  }
  // This app always has both, so a stack read as all routes or no routes was read wrongly.
  if (!layers.some((l) => l.kind === "route")) throw broken(`no route found among ${layers.length} layers`);
  if (!layers.some((l) => l.kind === "use")) throw broken(`no middleware found among ${layers.length} layers`);
  return layers;
}

// The requests each middleware is run on, alone: [name, method, path, headers, body]. Each is
// there to bring out what one kind of middleware does, noted beside it.
const JSON_TYPE = { "Content-Type": "application/json" };
const padded = (bytes) => JSON.stringify({ pad: "x".repeat(bytes) });
const PROBES = [
  ["api", "GET", "/api/me", {}], // the API's headers, the sign-in check, the /api 404, the app-only checks
  ["app", "GET", "/api/me", { "Snaplog-App-Version": "not a version" }], // the app-version check
  ["file", "GET", "/app.js", {}], // the versioned files, express.static
  ["page", "GET", "/privacy", {}], // the static pages
  ["static", "GET", "/icon.svg", {}], // express.static
  ["text", "POST", "/api/me", { "Content-Type": "text/plain" }, "x"], // jsonOnly
  ["3kb", "POST", "/api/me", JSON_TYPE, padded(3_000)], // over the 2 kb reader's limit
  ["20kb", "POST", "/api/me", JSON_TYPE, padded(20_000)], // over the 16 kb reader's
  ["500kb", "POST", "/api/me", JSON_TYPE, padded(500_000)], // over the 400 kb meal reader's
];
// What an error handler (a function of four arguments) is handed instead, one per request.
const ERRORS = [
  ["parse", () => Object.assign(new SyntaxError("probe"), { type: "entity.parse.failed", status: 400 })],
  ["large", () => Object.assign(new Error("probe"), { type: "entity.too.large", status: 413 })],
  ["uri", () => new URIError("probe")],
];

/**
 * Runs a middleware alone, on every probe, and says what it did with each, grouped: "next" (with
 * the headers it set), "throws <status>" or "answers <status>". A plain "next", setting nothing,
 * is left out. Never given a route's own handler, which would do its work. One server holds an
 * app per middleware, on 127.0.0.1.
 */
async function makeProber() {
  const apps = [];
  const server = http.createServer((req, res) => apps[Number(req.headers["x-probe-app"])](req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const known = new Map();
  async function describe(fn, mount) {
    const key = JSON.stringify(mount);
    if (!known.has(fn)) known.set(fn, new Map());
    if (known.get(fn).has(key)) return known.get(fn).get(key);
    const probe = express();
    probe.disable("x-powered-by");
    const errorHandler = fn.length === 4;
    if (errorHandler) probe.use((req, res, next) => next(ERRORS.find(([id]) => id === req.headers["x-probe-error"])[1]()));
    probe.use(mount, fn);
    probe.use((req, res) => {
      const set = res.getHeaderNames().sort();
      res.set("x-probe", "next").json(set);
    });
    // eslint-disable-next-line no-unused-vars
    probe.use((err, req, res, next) => res.set("x-probe", "threw").json(err.status ?? err.statusCode ?? String(err)));
    apps.push(probe);
    const list = errorHandler ? ERRORS.map(([id]) => [id, "GET", "/api/me", { "x-probe-error": id }]) : PROBES;
    const groups = new Map();
    for (const [id, method, path, headers, body] of list) {
      const res = await fetch(base + path, {
        method, body, redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { ...headers, "x-probe-app": String(apps.length - 1) },
      });
      const said = res.headers.get("x-probe");
      const outcome =
        said === "next" ? ["next", ...(await res.json()).map((h) => `+${h}`)].join(" ")
        : said === "threw" ? `throws ${await res.json()}`
        : (await res.arrayBuffer(), `answers ${res.status}`);
      if (outcome === "next") continue;
      if (!groups.has(outcome)) groups.set(outcome, []);
      groups.get(outcome).push(id);
    }
    const words = groups.size
      ? `{${[...groups].map(([outcome, ids]) => `${outcome}: ${ids.length === list.length ? "every probe" : ids.join(" ")}`).join("; ")}}`
      : "";
    known.get(fn).set(key, words);
    return words;
  }
  return { describe, close: () => (server.closeAllConnections(), server.close()) };
}

/** The stack as lines of text, the form the fixture keeps. */
async function linesOf(layers, prober) {
  const lines = [];
  for (const layer of layers) {
    const mount = layer.paths.length === 1 ? layer.paths[0] : layer.paths;
    if (layer.kind === "use") {
      const does = layer.router ? " (a router of its own, not read here)" : await prober.describe(layer.fn, mount);
      lines.push(`use ${layer.paths.join(" ")} ${layer.name}${does}`);
      continue;
    }
    // The last handler in a chain is the route's own, which is never run alone: it would do its
    // work. A body reader (express.json(), named jsonParser) only reads, so it is, wherever it is.
    const chain = [];
    for (const [i, entry] of layer.chain.entries()) {
      const alone = i < layer.chain.length - 1 || entry.name === "jsonParser";
      chain.push(alone ? entry.name + (await prober.describe(entry.fn, "/")) : entry.name);
    }
    lines.push(`route ${layer.methods.join(",")} ${layer.paths.join(" ")} [${chain.join(" ")}]`);
  }
  return lines;
}

/**
 * Where the routes only a signed-in person reaches start and end: the run of routes just before
 * the layers that follow the last route. Before it, the stack is compared in order; within it, as
 * a set; after it, in order.
 */
function middle(kinds) {
  let end = kinds.length;
  while (end > 0 && kinds[end - 1] === "use") end--;
  let start = end;
  while (start > 0 && kinds[start - 1] === "route") start--;
  return [start, end];
}
const kindOf = (line) => line.split(" ")[0];

/** `want` turned into `got` with the fewest lines taken away and added: [" ", line] kept, ["-", line] or ["+", line]. */
function edits(want, got) {
  const n = want.length;
  const m = got.length;
  const common = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      common[i][j] = want[i] === got[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && want[i] === got[j]) {
      out.push([" ", want[i]]);
      i++;
      j++;
    } else if (i < n && (j === m || common[i + 1][j] >= common[i][j + 1])) {
      out.push(["-", want[i]]);
      i++;
    } else {
      out.push(["+", got[j]]);
      j++;
    }
  }
  return out;
}

/** The lines that differ, "-" for one only in `want` and "+" for one only in `got`, with two around each; "" when none do. */
function lineDiff(want, got) {
  const out = edits(want, got).map(([op, line]) => `  ${op} ${line}`);
  const changed = out.flatMap((l, k) => (l.startsWith("    ") ? [] : [k]));
  if (!changed.length) return "";
  const shown = [];
  out.forEach((l, k) => {
    if (changed.some((c) => Math.abs(c - k) <= 2)) shown.push(l);
    else if (shown.at(-1) !== "    ...") shown.push("    ...");
  });
  return shown.join("\n");
}

/** The lines of `a` that are not in `b`, a line there twice counted twice. */
function without(a, b) {
  const left = [...b];
  return a.filter((line) => {
    const k = left.indexOf(line);
    if (k === -1) return true;
    left.splice(k, 1);
    return false;
  });
}

// The fixture's "alone" lists: a switch's stack as changes to "nothing". In the two ordered parts,
// each hunk is headed by the layer of "nothing" it follows, and holds the layers it takes away
// ("- ") and adds ("+ ") there, in order. The signed-in routes, compared as a set, have one hunk of
// their own, headed by SIGNED_IN, with no place.
const SIGNED_IN = "@@ among the signed-in routes, compared as a set";
const AFTER = /^@@ (?:at the start|after layer (\d+) of "nothing": (.*))$/;

/** `got` written as changes to `base` (the "nothing" list), in the form above. */
function changesFrom(base, got) {
  const [bs, be] = middle(base.map(kindOf));
  const [gs, ge] = middle(got.map(kindOf));
  const out = [];
  const ordered = (b, g, offset) => {
    let at = offset;
    let open = false;
    for (const [op, line] of edits(b, g)) {
      if (op === " ") {
        at++;
        open = false;
        continue;
      }
      if (!open) out.push(at === 0 ? "@@ at the start" : `@@ after layer ${at} of "nothing": ${base[at - 1]}`);
      open = true;
      out.push(`${op} ${line}`);
      if (op === "-") at++;
    }
  };
  ordered(base.slice(0, bs), got.slice(0, gs), 0);
  const removed = without(base.slice(bs, be), got.slice(gs, ge)).sort();
  const added = without(got.slice(gs, ge), base.slice(bs, be)).sort();
  if (removed.length || added.length) out.push(SIGNED_IN, ...removed.map((l) => `- ${l}`), ...added.map((l) => `+ ${l}`));
  ordered(base.slice(be), got.slice(ge), be);
  return out;
}

/** `base` (the "nothing" list) with `changes` (changesFrom's form) made to it. Throws, saying where, if they do not fit it. */
function applyChanges(base, changes, name) {
  const unfit = (why) =>
    new Error(`test/route-order.json's "alone" list for ${name} does not fit its "nothing" list: ${why}. ${UPDATE} writes both again.`);
  const [bs, be] = middle(base.map(kindOf));
  const signedIn = base.slice(bs, be);
  const out = [];
  let at = 0; // the next layer of base to copy
  let hunk = null;
  // Copies base up to layer n, putting in the signed-in routes, as changed, on the way past them.
  const copyTo = (n) => {
    if (at <= bs && n >= be) {
      out.push(...base.slice(at, bs), ...signedIn);
      at = be;
    }
    out.push(...base.slice(at, n));
    at = n;
  };
  for (const entry of changes) {
    const header = AFTER.exec(entry);
    if (entry === SIGNED_IN) {
      if (at > bs) throw unfit(`"${entry}" comes after a hunk past the signed-in routes`);
      hunk = "set";
    } else if (header) {
      const n = Number(header[1] ?? 0);
      if (n > base.length || (n && base[n - 1] !== header[2])) throw unfit(`"nothing" has no layer ${n} that is ${header[2]}`);
      if (n < at || (n > bs && n < be)) throw unfit(`"${entry}" is out of order, or among the signed-in routes`);
      copyTo(n);
      hunk = "ordered";
    } else if (entry.startsWith("+ ") && hunk) {
      (hunk === "set" ? signedIn : out).push(entry.slice(2));
    } else if (entry.startsWith("- ") && hunk === "ordered") {
      if (base[at] !== entry.slice(2) || (at >= bs && at < be)) throw unfit(`"${entry}" is not layer ${at + 1} of "nothing", ${base[at]}`);
      at++;
    } else if (entry.startsWith("- ") && hunk === "set") {
      const k = signedIn.indexOf(entry.slice(2));
      if (k === -1) throw unfit(`"${entry}" is not one of the signed-in routes of "nothing"`);
      signedIn.splice(k, 1);
    } else {
      throw unfit(`"${entry}" is not a hunk's heading, or a layer added or taken away under one`);
    }
  }
  copyTo(base.length);
  return out;
}

/** Every configuration's stack, read once, and the fixture (written first under UPDATE_ROUTE_ORDER=1). */
let loading;
const load = () =>
  (loading ??= (async () => {
    const stacks = {};
    const prober = await makeProber();
    try {
      for (const [name, options] of Object.entries(BUILT)) {
        const { log } = console;
        console.log = () => {}; // with openSignup, createApp says the free AI program has started
        let app;
        try {
          app = build(options);
        } finally {
          console.log = log;
        }
        const layers = readStack(app);
        stacks[name] = { layers, lines: await linesOf(layers, prober) };
      }
    } finally {
      prober.close();
    }
    if (process.env.UPDATE_ROUTE_ORDER === "1") {
      const written = {
        about: "Every layer of the app's router stack, in order, as test/route-order.test.js reads it. Written by that test; read its header before changing this.",
        ...Object.fromEntries(Object.keys(CONFIGS).map((name) => [name, stacks[name].lines])),
        alone: Object.fromEntries(ALONE.map((name) => [name, changesFrom(stacks.nothing.lines, stacks[`only ${name}`].lines)])),
      };
      fs.writeFileSync(FIXTURE, `${JSON.stringify(written, null, 2)}\n`);
    }
    return { stacks, fixture: JSON.parse(fs.readFileSync(FIXTURE, "utf8")) };
  })());

/** Compares two stacks in the three parts the header describes, and fails with the lines that differ in each. */
function compareStacks(want, got, { said, then }) {
  const [ws, we] = middle(want.map(kindOf));
  const [gs, ge] = middle(got.map(kindOf));
  const parts = [
    ["From the first layer through the last middleware before the signed-in routes, in order", want.slice(0, ws), got.slice(0, gs)],
    ["The signed-in routes, compared as a set (sorted here)", want.slice(ws, we).sort(), got.slice(gs, ge).sort()],
    ["After the last route, in order", want.slice(we), got.slice(ge)],
  ];
  const problems = parts.flatMap(([what, w, g]) => {
    const diff = lineDiff(w, g);
    return diff ? [`${what}:\n${diff}`] : [];
  });
  if (problems.length) assert.fail([said, ...problems, then].join("\n\n"));
}

for (const name of Object.keys(CONFIGS)) {
  test(`the router stack with ${name === "everything" ? "every optional part on" : "no optional part"} is the one in test/route-order.json`, async () => {
    const { stacks, fixture } = await load();
    const want = fixture[name];
    assert.ok(Array.isArray(want) && want.length, `test/route-order.json has no "${name}" list; ${UPDATE} writes it`);
    compareStacks(want, stacks[name].lines, {
      said: `The app's router stack ("${name}") is not the one in test/route-order.json. A line marked - is in the fixture and was not found; one marked + was found and is not in it.`,
      then:
        "If this change only moves code, the move changed what runs or its order: put it back. " +
        `If the change is meant to alter the stack, regenerate the fixture (${UPDATE}) and say in the pull request why each line changed.`,
    });
  });
}

for (const name of ALONE) {
  test(`the router stack with only ${name} on is "nothing" with the changes test/route-order.json lists for ${name}`, async () => {
    const { stacks, fixture } = await load();
    const changes = fixture.alone?.[name];
    assert.ok(Array.isArray(changes) && changes.length, `test/route-order.json has no "alone" list for ${name}; ${UPDATE} writes it`);
    compareStacks(applyChanges(fixture.nothing, changes, name), stacks[`only ${name}`].lines, {
      said:
        `The app's router stack with only ${name} on is not "nothing" with the changes test/route-order.json lists for ${name} ("alone"). ` +
        "A line marked - was expected and not found; one marked + was found and not expected.",
      then:
        `A layer marked + here that another switch adds, or one marked - that ${name} adds, is in a block under the wrong switch: ` +
        "if this change only moves code, put the block back under its own. " +
        `If the change is meant to alter which switch adds what, regenerate the fixture (${UPDATE}) and say in the pull request why each line changed.`,
    });
  });
}

test("what the switches add alone is, together, what \"everything\" adds to \"nothing\"", async () => {
  const { fixture } = await load();
  const sorted = Object.keys(CONFIGS.everything).filter((option) => !ALONE.includes(option) && !(option in QUIET));
  assert.deepEqual(sorted, [], "each option in \"everything\" goes in ALONE if it changes the stack, or in QUIET if it does not");
  const changed = (lines) => lines.filter((l) => !l.startsWith("@@ ")).sort();
  const fromEach = changed(ALONE.flatMap((name) => fixture.alone?.[name] ?? []));
  const inEverything = changed([
    ...without(fixture.nothing, fixture.everything).map((l) => `- ${l}`),
    ...without(fixture.everything, fixture.nothing).map((l) => `+ ${l}`),
  ]);
  assert.deepEqual(
    inEverything, fromEach,
    "test/route-order.json's \"everything\" differs from its \"nothing\" by other layers than its \"alone\" lists add and take away together. " +
      "A block under two switches at once (google && apple) shows here, as does a switch that changes the stack put in \"everything\" " +
      `and not in ALONE: add it to ALONE, and regenerate the fixture (${UPDATE}).`,
  );
});

test("the options that change no layer, all on at once, leave the stack exactly as it is with none", async () => {
  const { stacks } = await load();
  const diff = lineDiff(stacks.nothing.lines, stacks.quiet.lines);
  assert.equal(
    diff, "",
    `With ${Object.keys(QUIET).join(", ")} on, the stack is not the one with none on (- with none, + with them):\n${diff}\n` +
      "An option that adds, takes away or changes a layer goes in ALONE, so that the layers it adds are pinned to it.",
  );
});

/** Whether a request exists that both routes take: a method in common, and a path both match. */
function clash(a, b) {
  const takes = (r) => new Set(r.methods.flatMap((m) => (m === "GET" ? ["GET", "HEAD"] : [m])));
  const [ma, mb] = [takes(a), takes(b)];
  const methods = ma.has("ALL") ? [...mb] : mb.has("ALL") ? [...ma] : [...ma].filter((m) => mb.has(m));
  if (!methods.length) return null;
  for (const pa of a.paths) {
    for (const pb of b.paths) {
      const sa = pa.split("/");
      const sb = pb.split("/");
      if (sa.length !== sb.length) continue;
      // Where one has a parameter, the other's word fills it; where both do, any word.
      const both = sa.map((s, k) => (s.startsWith(":") ? (sb[k].startsWith(":") ? "1" : sb[k]) : s));
      if (sa.every((s, k) => s.startsWith(":") || sb[k].startsWith(":") || s.toLowerCase() === sb[k].toLowerCase())) {
        const path = both.join("/");
        // The router must agree, or the reading of paths here is wrong.
        assert.ok(a.matches(path) && b.matches(path), `${pa} and ${pb} were taken to share ${path}, and the router does not match it to both`);
        return `${methods.join(",")} ${path}: ${pa} and ${pb}`;
      }
    }
  }
  return null;
}

test("no two routes a signed-in person reaches take the same request, so their order cannot change an answer", async () => {
  const { stacks } = await load();
  for (const [name, { layers }] of Object.entries(stacks)) {
    const [start, end] = middle(layers.map((l) => l.kind));
    const routes = layers.slice(start, end);
    assert.ok(routes.length >= 40, `"${name}": only ${routes.length} routes after the general reader; the stack was not read as expected`);
    // Only words and :parameters, which is all clash() understands: no wildcard, no optional part.
    const odd = routes.flatMap((r) => r.paths).filter((p) => !/^(\/(:\w+|[\w.-]+))+$/.test(p));
    assert.deepEqual(odd, [], `"${name}": paths this test cannot compare; teach clash() their form`);
    // And each is matched by its own route, with a word in every parameter.
    for (const r of routes) for (const p of r.paths) assert.ok(r.matches(p.replace(/:\w+/g, "1")), `${p} does not match itself`);
    const clashes = [];
    for (let i = 0; i < routes.length; i++) {
      for (let j = i + 1; j < routes.length; j++) {
        const found = clash(routes[i], routes[j]);
        if (found) clashes.push(found);
      }
    }
    assert.deepEqual(
      clashes, [],
      `"${name}": these routes take the same request, so the first registered answers it. Their order matters, ` +
        "and the comparison of the signed-in routes as a set in this file no longer holds for them.",
    );
  }
});

// The app has neither today, so they are tried on scratch apps: a route that app.all() adds, and
// one that runs a different chain for each method, which readStack cannot write as one line and
// says so, naming the route, rather than blame the router's internals.
test("readStack reads an app.all() route as one that takes every method, and names a route it cannot read", () => {
  const own = (req, res) => res.end();
  const first = (req, res, next) => next();
  const scratch = express();
  scratch.use(first);
  scratch.all("/every", function guard(req, res, next) {
    next();
  }, own);
  scratch.get("/every", own);
  const [use, every, one] = readStack(scratch);
  assert.deepEqual([use.kind, use.name], ["use", "first"]);
  assert.deepEqual([every.methods, every.paths, every.chain.map((e) => e.name)], [["ALL"], ["/every"], ["guard", "own"]]);
  assert.deepEqual([one.methods, one.paths, one.chain.map((e) => e.name)], [["GET"], ["/every"], ["own"]]);
  // It takes every request to its path, so the GET route there is never reached: a clash.
  assert.equal(clash(every, one), "GET,HEAD /every: /every and /every");

  const split = express();
  split.use(first);
  split.route("/split").get(function show(req, res) {
    res.end();
  }).post(function save(req, res) {
    res.end();
  });
  assert.throws(() => readStack(split), (err) => {
    assert.match(err.message, /^Route layer 1 \(\/split\) runs different handlers for different methods \(GET: show; POST: save\)/);
    assert.doesNotMatch(err.message, /internals/);
    return true;
  });
});

// ---------- OPTIONS ----------
//
// No route here takes OPTIONS, so what answers one is whatever the stack holds for that path: the
// router's own answer (200, with an Allow header listing the methods of the routes that match),
// once a request has passed every layer; the sign-in check (401); the /api 404; or Express's own
// 404. A route moved into an express.Router() of its own would change that: a router answers
// OPTIONS itself at the end of its own stack, so OPTIONS /api/register would be a 200 with
// "Allow: POST" instead of the sign-in check's 401. This pins today's answers.
test("OPTIONS is answered as it is today, signed in and signed out", async () => {
  const app = build({ google: fakeGoogle, apple: fakeApple, googleApp: fakeGoogleApp, publicUrl: "https://app.example" });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const signup = await fetch(`${base}/api/register`, {
      method: "POST", headers: JSON_TYPE,
      body: JSON.stringify({ name: "Opal", password: "longenough", familyCode: "pancakes", ...BOXES }),
    });
    assert.equal(signup.status, 201);
    const cookie = signup.headers.get("set-cookie").split(";")[0];
    const expected = [
      // Outside /api, at a route's path: the router's answer, after every layer.
      "signed out OPTIONS / -> 200, Allow: GET, HEAD",
      "signed out OPTIONS /admin.js -> 200, Allow: GET, HEAD",
      "signed out OPTIONS /auth/google -> 200, Allow: GET, HEAD",
      "signed out OPTIONS /auth/google/link -> 200, Allow: POST",
      // A file or page that middleware sends, and an address with nothing: Express's own 404.
      "signed out OPTIONS /app.js -> 404, no Allow, not JSON",
      "signed out OPTIONS /privacy -> 404, no Allow, not JSON",
      "signed out OPTIONS /icon.svg -> 404, no Allow, not JSON",
      "signed out OPTIONS /no-such-page -> 404, no Allow, not JSON",
      // Under /api, signed out: the sign-in check, whether the route is before it or after it,
      // takes a body or not, or does not exist.
      "signed out OPTIONS /api/config -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/register -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/password/forgot -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/apple/nonce -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/google/signin -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/me -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/meals -> 401, no Allow, Please sign in.",
      "signed out OPTIONS /api/no-such-route -> 401, no Allow, Please sign in.",
      // Signed in: the /api 404, after every route.
      "signed in OPTIONS / -> 200, Allow: GET, HEAD",
      "signed in OPTIONS /no-such-page -> 404, no Allow, not JSON",
      "signed in OPTIONS /api/config -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/register -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/me -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/meals -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/meals/1 -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/me/delete/apple -> 404, no Allow, Not found.",
      "signed in OPTIONS /api/no-such-route -> 404, no Allow, Not found.",
    ];
    const answered = [];
    for (const line of expected) {
      const [, who, path] = /^(signed (?:in|out)) OPTIONS (\S+) ->/.exec(line);
      const res = await fetch(base + path, { method: "OPTIONS", headers: who === "signed in" ? { cookie } : {} });
      const allow = res.headers.get("allow");
      const json = res.headers.get("content-type")?.includes("json");
      const said = json ? (await res.json()).error : (await res.arrayBuffer(), null);
      answered.push(`${who} OPTIONS ${path} -> ${res.status}, ${allow === null ? "no Allow" : `Allow: ${allow}`}${allow === null ? `, ${json ? said : "not JSON"}` : ""}`);
    }
    assert.deepEqual(answered, expected);
  } finally {
    server.close();
  }
});
