// The product's name on what the server sends to someone who has not signed in and runs no scripts: the
// home page and the web manifest (kindyj/snapandlog#157). Google's check of the sign-in branding reads
// the home page for the name, what the app does and the privacy policy.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createApp } from "../server/app.js";
import { openDb } from "../server/db.js";
import { listenOn } from "./serve.js";

const server = await listenOn(createApp({ db: openDb(":memory:") }));
const base = `http://127.0.0.1:${server.address().port}`;

test("the home page shows the name, what the app does and the privacy policy without any script", async () => {
  const res = await fetch(base + "/");
  assert.equal(res.status, 200);
  const html = (await res.text()).replace(/<!--[\s\S]*?-->/g, "");
  assert.match(html, /<title>Snap and Log<\/title>/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Snap and Log" \/>/);

  // What the page itself holds where the app draws: app.js replaces all of it on its first render.
  const inApp = html.match(/<div id="app">([\s\S]*?)<\/div>/)?.[1] ?? "";
  const words = inApp.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  assert.match(inApp, /<h1>Snap and Log<\/h1>/);
  assert.ok(words.includes("Snap and Log is a calorie tracker: you photograph a meal or scan a packaged food's barcode, check and correct the calories and macros, and save them to your day."), words);
  assert.ok(words.includes("If you sign in with Google, the app uses your Google account to sign you in."), words);
  assert.match(inApp, /<a href="\/privacy">Privacy policy<\/a>/);
  assert.equal((await fetch(base + "/privacy")).status, 200);
});

test("the web manifest gives the name, in full and as the short name", async () => {
  const res = await fetch(base + "/manifest.webmanifest");
  assert.equal(res.status, 200);
  const manifest = await res.json();
  assert.equal(manifest.name, "Snap and Log");
  assert.equal(manifest.short_name, "Snap and Log");
});

test("the sign-in screen the app draws is headed by the same name", async () => {
  const source = (await readFile(new URL("../public/app.js", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const screen = source.match(/function viewAuth\(\) \{[\s\S]*?\n\}\n/)?.[0] ?? "";
  assert.match(screen, /h\("h1", \{\}, "Snap and Log"\)/);
  assert.doesNotMatch(source, /Calorie Tracker/);
});
