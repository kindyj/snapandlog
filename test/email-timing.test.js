// "Forgot password" must not show, by how long it or the next request takes, whether an address is
// confirmed on an account (issue #5; the review of PR #263 measured a 14 ms step on the next
// request, from the lookup and three commits that ran just after the answer). Here the database is
// a file in DELETE journal mode, as on the live site, so each commit creates, syncs and deletes a
// journal file and costs what it costs there. Client and server share this process's one thread,
// so whatever the server does after answering lands inside the client's own round trip: the time
// from asking to the answer of the next request takes it in either way.
//
// On a disk where a commit costs next to nothing (a RAM disk), this cannot see the difference it
// guards against, and passes whatever the code does.
//
// It compares the fastest timing of each series. Other work on the machine (other test files, in
// parallel) only ever adds time, at random: under three full suites at once it moved the medians by
// tens of milliseconds either way, and it left so few timings untouched that the 10th percentiles
// failed too (2 runs in 40 on Node 22.13.1, steps of 7 and 18 ms, when only three of one series'
// 40 timings missed the load). The fastest needs one such timing in each series. The oracle adds
// its time to every timing of a confirmed address, so it shows in the fastest too.
// An oracle that spares even one ask cannot be seen here: test/email.test.js's statement trace ("neither looks it up nor writes") catches that.
//
// Before a change here, the step must still fail on the old oracle. To recreate it, have
// /api/password/forgot look the address up just after answering and, for a confirmed one, make
// three commits (as 7aed831 did); the step is then about 12 ms or more.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { HEALTH_CONSENT, createApp } from "../server/app.js";
import { openDb } from "../server/db.js";

// The two boxes both sign-up paths require (issues #114 and #260).
const BOXES = { adult: true, health_consent: true, consent_version: HEALTH_CONSENT.version };

const fastest = (list) => Math.min(...list);

test("\"Forgot password\" takes as long, and so does the request after it, for an address on an account as for one on none", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-timing-"));
  const db = openDb(path.join(dir, "calories.db"), "DELETE");
  const app = createApp({
    db, analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
    familyCode: "pancakes", publicUrl: "https://app.example", mail: { send: async () => ({ id: "m" }) },
    // Every limit high, so each ask is one the server acts on.
    limits: { mailPerAddressPerHour: 1e6, mailResetsPerAddressPerDay: 1e6, mailResetQuietMinutes: 0, mailsPerDay: 1e6, mailVisitorPerHour: 1e6 },
    mailTickMs: 24 * 60 * 60 * 1000, // the asks wait; no tick lands among the timings
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    app.locals.stopMail();
    server.closeAllConnections();
    server.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Ann, with a password and a confirmed address, put straight into the database.
  const signup = await fetch(`${base}/api/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ann", password: "longenough", familyCode: "pancakes", ...BOXES }),
  });
  assert.equal(signup.status, 201);
  db.prepare("UPDATE users SET email = 'ann@example.com', email_verified_at = '2026-12-06 12:00:00' WHERE name = 'Ann'").run();

  /** From asking to the answer of the request after it. */
  async function timed(email) {
    const started = performance.now();
    const asked = await fetch(`${base}/api/password/forgot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
    assert.equal(asked.status, 200);
    await asked.arrayBuffer();
    await (await fetch(`${base}/api/config`)).arrayBuffer();
    return performance.now() - started;
  }
  for (let i = 0; i < 5; i++) await timed(i % 2 ? "ann@example.com" : "nobody@example.com"); // warm up
  const confirmed = [];
  const unknown = [];
  for (let i = 0; i < 40; i++) {
    confirmed.push(await timed("ann@example.com"));
    unknown.push(await timed("nobody@example.com"));
  }
  const step = fastest(confirmed) - fastest(unknown);
  assert.ok(step < 2, `an address on an account took ${step.toFixed(2)} ms longer (fastest ${fastest(confirmed).toFixed(2)} and ${fastest(unknown).toFixed(2)} ms)`);
});
