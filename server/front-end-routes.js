// The front end and the static files: the four versioned files (app.js, style.css and the two
// vendored barcode files), sent from the bytes read at start; the page; the static pages (the
// acknowledgements, the three legal pages and the support page); express.static for the rest of public/; and the free
// AI program's admin screen (GET /admin.js). They come early in the app's one router stack, before
// every route under /api, in an order that is pinned exactly, and createApp adds them by calling
// registerFrontEnd where they were registered before, in server/app.js, just after ctx is built.
// The front end's files are read (frontEnd and current) and the page's policy is made (csp) in
// server/app.js, once per app, where they were: every /api answer's X-Front-End-Version header
// reads current() too. Nothing at module level here keeps state: the module is evaluated once,
// and every app a process builds shares it.
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentUser } from "./auth.js";

// The free AI program's admin screen (issue #65), sent to admins only (GET /admin.js).
const adminScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "admin", "admin.js");

/** Adds the front end's handlers to `app`. `ctx` is createApp's, described where it is built in server/app.js. */
export function registerFrontEnd(app, { csp, current, db, frontEndFromDisk, publicRoot, secureCookies }) {
  // The four versioned files are sent from the bytes read at start, by this handler and not
  // express.static. At the address that names those bytes (`?v=<tag>`) they are kept for a year;
  // at any other (no version, or one that is not the file's: an old page after a deploy, a new
  // one reaching a rolled-back server) they are the same bytes, 200, `no-cache`, never a 404 and
  // never given a life. The ETag is the tag, strong, so a revalidation costs a 304. A Range
  // header is ignored: the answer is the whole file, 200, so no partial answer is marked immutable.
  // Another spelling of the address (an encoded letter, doubled slashes) is sent to the plain one.
  // Capitals are not: /APP.JS goes on to express.static and its default headers.
  const mimeOf = (name) => (name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8");
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let p;
    try {
      // . and .. segments are resolved too (/./app.js, /vendor/%2e%2e/app.js). What is sent to is
      // always one of the four names (checked below), so the redirect can never point off this site.
      p = path.posix.normalize(decodeURIComponent(req.path).replace(/\/{2,}/g, "/"));
    } catch {
      return next();
    }
    const now = current();
    const name = p.slice(1);
    if (!now.files.has(name)) return next();
    if (req.path !== p) {
      const q = req.originalUrl.indexOf("?");
      return res.redirect(308, p + (q === -1 ? "" : req.originalUrl.slice(q)));
    }
    const tag = now.tags.get(name);
    const asked = typeof req.query.v === "string" ? req.query.v : null;
    const forAYear = asked === tag && !frontEndFromDisk;
    res.set({
      "Cache-Control": forAYear ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: `"${tag}"`,
      "Content-Type": mimeOf(name),
    });
    res.send(now.files.get(name));
  });
  app.get(["/", "/index.html"], (req, res) => {
    res.set("Cache-Control", "no-store").set("Content-Security-Policy", csp).type("html").send(current().page);
  });
  // The static pages: the acknowledgements, and the privacy policy, the consumer health data
  // privacy policy and the terms of use (#141), and the support page, which App Store Connect needs
  // an address for; scripts/legal-pages.mjs makes these four from docs/legal/ and docs/support.md.
  // They need their stylesheets and icon, which the deny-all policy would block, so they get those
  // two directives and nothing else (no script, no WebAssembly, no forms). Each has one address;
  // another spelling of it (a trailing slash, an encoded letter, capitals, and for the four
  // made pages the file's own name) goes to that one, so there is one address to link to, and the
  // licences page's relative stylesheet loads. Doubled slashes at the start and dot segments are
  // not redirected: //privacy.html goes on to express.static.
  const staticPageCsp = "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'";
  const STATIC_PAGES = [
    { path: "/licenses.html", file: "licenses.html", spellings: /^\/licenses\.html\/?$/i },
    { path: "/privacy", file: "privacy.html", spellings: /^\/privacy(\.html)?\/?$/i },
    { path: "/health-data", file: "health-data.html", spellings: /^\/health-data(\.html)?\/?$/i },
    { path: "/terms", file: "terms.html", spellings: /^\/terms(\.html)?\/?$/i },
    { path: "/support", file: "support.html", spellings: /^\/support(\.html)?\/?$/i },
  ];
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let p;
    try {
      p = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const page = STATIC_PAGES.find((s) => s.spellings.test(p));
    if (!page) return next();
    if (req.path !== page.path) return res.redirect(308, page.path);
    res.set("Content-Security-Policy", staticPageCsp).sendFile(page.file, { root: publicRoot });
  });
  app.use(express.static(publicRoot, { index: false }));
  // The admin screen of the free AI program (issue #65) is a module of its own, outside public/, so
  // the page everyone loads holds nothing of the program. It is sent to an
  // admin's session only, never kept by a browser; anyone else falls through to the same 404 as an
  // address the app does not have. The page loads it with import() (script-src 'self').
  const adminCode = () => fs.readFileSync(adminScript);
  const adminCodeAtStart = adminCode();
  app.get("/admin.js", (req, res, next) => {
    if (currentUser(db, req, secureCookies)?.role !== "admin") return next();
    res.set({ "Cache-Control": "no-store", "Content-Type": "text/javascript; charset=utf-8" });
    res.send(frontEndFromDisk ? adminCode() : adminCodeAtStart);
  });
}
