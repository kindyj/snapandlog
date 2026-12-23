// The decisions scripts/deploy.mjs makes (scripts/deploy-rules.mjs), given made-up answers from
// git, Azure, Kudu and the site. Nothing here talks to Azure; test/deploy-flow.test.js runs the
// whole script against a fake one. The records are shaped like Kudu's /api/deployments, and the
// times are those of the 2026-12-01 outage (#75) where that helps.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  KUDU_READ_MS, NO_GOING_BACK_PAST, TIMING, aclIsPrivate, checkBackupPath, checkClock, readBackupAnswer, readBlobList, requestId, chooseOurs, checkDeployments, checkGit, checkQuiet, checkSite, classifyHostFiles,
  copiesToDelete, copyName, copyWasQuiet, ended, firstBuild, inProgress, isTemporary, judgeBuild, judgeObserved, lookSince, sinceOurSend, sinceSend, judgeSite, lockIsStale, parseArgs, parseTime,
  describeRecord, fetchErrorText, isLocalFetchFault, kuduNotAnswering, pickOurDeployment, printable, redact, resendProblems, sendVerdict, siteDistance, siteDownAdvice, thisMachineFault, withoutAges,
} from "../scripts/deploy-rules.mjs";

const at = (s) => Date.parse(s);

test("a site that does not come up is told to go back only to a commit that can run on the database", () => {
  const back = /To go back, check out the previous commit/;
  assert.match(siteDownAdvice({ head: true, running: true }), back);
  // A rollback being deployed: the commit before it is the newer one.
  assert.match(siteDownAdvice({ head: false, running: true }), back);
  assert.match(siteDownAdvice({ head: false, running: false }), back);
  const forward = siteDownAdvice({ head: true, running: false });
  assert.doesNotMatch(forward, back);
  assert.match(forward, /Do not go back to a commit without keepBirthYears in server\/db\.js.*Fix the fault in a new commit and deploy that\./);
  // What the rule looks for is really in the code, and the doc it names says why.
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.ok(fs.readFileSync(path.join(root, NO_GOING_BACK_PAST.file), "utf8").includes(NO_GOING_BACK_PAST.word));
  assert.match(fs.readFileSync(path.join(root, "docs/deploy.md"), "utf8"), new RegExp(`Do not roll back past.*${NO_GOING_BACK_PAST.word}`));
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;

function record(id, received, { status = 4, complete = true, took = 40 * SECOND, text = "" } = {}) {
  const r = at(received);
  return {
    id, status, complete, status_text: text,
    received_time: new Date(r).toISOString().replace("Z", "0000Z"), // Kudu writes seven fraction digits
    end_time: complete ? new Date(r + took).toISOString() : null,
  };
}

test("times are read as Kudu, the file API and Azure write them", () => {
  assert.equal(parseTime("2026-12-01T16:11:07.9117414Z"), at("2026-12-01T16:11:07.911Z"));
  assert.equal(parseTime("2026-12-02T02:04:48.8893864+00:00"), at("2026-12-02T02:04:48.889Z"));
  // Azure's lastModifiedTimeUtc has no zone, and is UTC whatever this machine's zone is.
  assert.equal(parseTime("2026-12-02T01:46:33.543333"), at("2026-12-02T01:46:33.543Z"));
  assert.equal(parseTime("2026-12-02T01:46:33"), at("2026-12-02T01:46:33Z"));
  for (const bad of ["", null, undefined, "yesterday", "2026-12-02"]) assert.ok(Number.isNaN(parseTime(bad)));
});

test("a deploy is of origin/main, from a tree with no uncommitted changes, unless told otherwise", () => {
  const main = "a".repeat(40);
  assert.deepEqual(checkGit({ dirty: [], head: main, originMain: main }), []);

  const dirty = checkGit({ dirty: ["server/app.js"], head: main, originMain: main });
  assert.equal(dirty.length, 1);
  assert.match(dirty[0], /server\/app\.js.*--allow-dirty/);
  assert.deepEqual(checkGit({ dirty: ["server/app.js"], head: main, originMain: main }, { allowDirty: true }), []);

  const other = checkGit({ dirty: [], head: "b".repeat(40), originMain: main, ahead: 2, behind: 1 });
  assert.equal(other.length, 1);
  assert.match(other[0], /2 ahead of and 1 behind origin\/main.*--allow-other-commit/);
  assert.match(checkGit({ dirty: [], head: "b".repeat(40), originMain: main, behind: 3 })[0], /3 behind origin/);
  assert.deepEqual(checkGit({ dirty: [], head: "b".repeat(40), originMain: main }, { allowOtherCommit: true }), []);
});

test("a deploy waits for another deployment that is running or has just finished", () => {
  const now = at("2026-12-01T16:52:00Z");

  const running = checkDeployments([record("aaaa1111", "2026-12-01T16:51:00Z", { status: 1, complete: false, text: "Running oryx build..." })], now);
  assert.equal(running.problems.length, 1);
  assert.match(running.problems[0], /aaaa1111.*still running \(building: Running oryx build\.\.\.\)/);

  // The 16:35 deploy finished at 16:35:56; at 16:37 the app may still be restarting.
  const finished = checkDeployments([record("c1faaff9", "2026-12-01T16:35:00Z", { took: 56 * SECOND })], at("2026-12-01T16:37:00Z"));
  assert.equal(finished.problems.length, 1);
  assert.match(finished.problems[0], /finished at 2026-12-01T16:35:56Z.*after 2026-12-01T16:37:56Z/);

  const settled = checkDeployments([record("c1faaff9", "2026-12-01T16:35:00Z", { took: 56 * SECOND })], now);
  assert.deepEqual(settled.problems, []);
  assert.match(settled.notes[0], /last deployment finished at 2026-12-01T16:35:56Z/);

  // A build that died long ago (the 16:52 one stayed at status 1) is a note, not a reason to wait for ever.
  const dead = checkDeployments([record("dead0000", "2026-12-01T16:52:21Z", { status: 1, complete: false })], at("2026-12-01T17:40:00Z"));
  assert.deepEqual(dead.problems, []);
  assert.match(dead.notes[0], /dead0000.*never finished.*dead build/);

  assert.deepEqual(checkDeployments([], now).problems, []);
});

test("a deploy waits 5 minutes after a setting change: the 2026-12-01 outage", () => {
  // The setting was written at 16:52:13 and the deploy sent at 16:52:21. Azure's
  // lastModifiedTimeUtc moved at once; the activity log may not show it for minutes.
  const outage = checkQuiet({ state: "Running", lastModified: "2026-12-01T16:52:13.1" }, at("2026-12-01T16:52:21Z"));
  assert.equal(outage.problems.length, 1);
  assert.match(outage.problems[0], /changed at 2026-12-01T16:52:13Z, 8 s ago.*cut off mid-build.*after 2026-12-01T16:57:13Z/);

  const calm = checkQuiet({ state: "Running", lastModified: "2026-12-01T16:30:00" }, at("2026-12-01T16:52:21Z"));
  assert.deepEqual(calm.problems, []);
  assert.match(calm.notes[0], /last changed at 2026-12-01T16:30:00Z \(22 min ago\)/);

  const stopped = checkQuiet({ state: "Stopped", lastModified: "2026-12-01T10:00:00" }, at("2026-12-01T16:52:21Z"));
  assert.match(stopped.problems[0], /Stopped.*backup back/);
});

test("when Azure does not say when the configuration changed, the deploy refuses unless told otherwise", () => {
  const now = at("2026-12-01T16:52:21Z");
  for (const lastModified of [undefined, null, "", "Tuesday", "2026-12-01"]) {
    const { problems } = checkQuiet({ state: "Running", lastModified }, now);
    assert.equal(problems.length, 1, String(lastModified));
    assert.match(problems[0], /cannot be checked.*--unknown-config-time-ok/);
    assert.deepEqual(checkQuiet({ state: "Running", lastModified }, now, { unknownConfigTimeOk: true }).problems, []);
  }
});

test("an app that started in the last 5 minutes was restarted, and the deploy waits", () => {
  const now = at("2026-12-02T01:50:00Z");
  // On 2026-12-02 the start script moved node_modules at 01:48:38, after the 01:46:33 setting change.
  const { problems } = checkQuiet({ state: "Running", lastModified: "2026-12-01T10:00:00", lastStart: at("2026-12-02T01:48:38Z") }, now);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /app started at 2026-12-02T01:48:38Z.*after 2026-12-02T01:53:38Z/);
  const calm = checkQuiet({ state: "Running", lastModified: "2026-12-01T10:00:00", lastStart: at("2026-12-02T01:40:00Z") }, now);
  assert.deepEqual(calm.problems, []);
  // An app that cannot start restarts again and again; with the site down, the fix must still go out.
  const looping = checkQuiet({ state: "Running", lastModified: "2026-12-01T10:00:00", lastStart: at("2026-12-02T01:49:30Z") }, now, { siteDownOk: true });
  assert.deepEqual(looping.problems, []);
  assert.match(looping.notes.join(" "), /started at 2026-12-02T01:49:30Z.*--site-down-ok/);
  // --site-down-ok waives nothing else: a setting change still stops it.
  assert.equal(checkQuiet({ state: "Running", lastModified: "2026-12-02T01:48:00", lastStart: at("2026-12-02T01:49:30Z") }, now, { siteDownOk: true }).problems.length, 1);
});

test("a restart of the app or of its plan in the activity log counts, once per operation; a failed one does not", () => {
  const now = at("2026-12-01T14:51:00Z");
  const events = [
    { time: "2026-12-01T14:49:31Z", operation: "Microsoft.Web/sites/restart/action", status: "Started" },
    { time: "2026-12-01T14:49:31.5Z", operation: "Microsoft.Web/sites/restart/action", status: "Succeeded" },
    { time: "2026-12-01T14:50:00Z", operation: "Microsoft.Web/sites/config/write", status: "Failed" },
    { time: "2026-12-01T14:40:00Z", operation: "Microsoft.Web/sites/stop/action", status: "Succeeded" },
    { time: "2026-12-01T14:50:30Z", operation: "Microsoft.Web/sites/publishxml/action", status: "Succeeded" },
    { time: "2026-12-01T14:50:40Z", operation: "Microsoft.Web/serverfarms/write", status: "Succeeded" },
  ];
  const { problems } = checkQuiet({ state: "Running", lastModified: "2026-12-01T10:00:00", events }, now);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^sites\/restart\/action at 2026-12-01T14:49:31Z/);
  assert.match(problems[1], /^serverfarms\/write at 2026-12-01T14:50:40Z/);
});

test("this machine's clock must agree with Azure's, since every wait compares the two", () => {
  assert.deepEqual(checkClock(1200), []);
  assert.deepEqual(checkClock(-30 * SECOND), []);
  assert.match(checkClock(95 * SECOND)[0], /95 s ahead of Azure's/);
  assert.match(checkClock(-4 * MINUTE)[0], /240 s behind Azure's/);
  assert.match(checkClock(NaN)[0], /Could not read Azure's clock/);
});

test("the site must answer 200 first, unless the deploy is the fix", () => {
  assert.deepEqual(checkSite(200), []);
  assert.match(checkSite(503)[0], /answered 503.*--site-down-ok/);
  assert.match(checkSite(null)[0], /answered nothing/);
  assert.deepEqual(checkSite(503, { siteDownOk: true }), []);
});

test("Kudu not answering before the send is said plainly, with the status, how long, and the rule (#245)", () => {
  // As on 2026-12-03: no answer within the script's 30 s, or a 500 after 43 s, with the site up.
  const none = kuduNotAnswering({ where: "snapandlog.scm.azurewebsites.net/api/deployments", ms: 30_000, error: "The operation was aborted due to timeout", site: 200 });
  assert.match(none, /^Kudu is not answering: snapandlog\.scm\.azurewebsites\.net\/api\/deployments gave no answer in 30 s \(The operation was aborted due to timeout\)\. The site answers 200\. /);
  const five = kuduNotAnswering({ where: "snapandlog.scm.azurewebsites.net/api/vfs/data/", status: 500, ms: 43_400, site: 200 });
  assert.match(five, /^Kudu is not answering: snapandlog\.scm\.azurewebsites\.net\/api\/vfs\/data\/ answered 500 after 43 s\. The site answers 200\. /);
  assert.match(kuduNotAnswering({ where: "x", ms: 30_000, site: null }), /^Kudu is not answering: x gave no answer in 30 s\. The site answers nothing\. /);
  for (const text of [none, five]) {
    assert.match(text, /Try again over about an hour; if Kudu still does not answer, write what was seen on an issue and stop\./);
    assert.match(text, /Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time/);
    assert.match(text, /\(docs\/deploy\.md, "When Kudu is not answering"\)\.$/);
  }
});

test("with the site not answering 200 too, the line does not advise waiting an hour", () => {
  for (const site of [null, 502, 503]) {
    const text = kuduNotAnswering({ where: "x", status: 502, ms: 1000, site });
    assert.match(text, new RegExp(`The site answers ${site ?? "nothing"}\\. The site is not answering 200 either, and waiting about an hour is for a site that is up: tell Josh now\\. Do not restart the app`));
    assert.doesNotMatch(text, /Try again over about an hour/);
  }
});

test("a fetch that fails for want of a name, a route or a trusted certificate is this machine's fault, not Kudu's", () => {
  const failed = (code, message) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(message), { code }) });
  for (const code of ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ENETDOWN", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
    assert.equal(isLocalFetchFault(failed(code, "x")), true, code);
  }
  // A server that refuses the handshake, or answers without TLS, is not this machine's doing.
  for (const code of ["ERR_SSL_WRONG_VERSION_NUMBER", "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE", "ERR_TLS_HANDSHAKE_TIMEOUT"]) assert.equal(isLocalFetchFault(failed(code, "x")), false, code);
  // A host with several addresses: every one must have failed this machine's way.
  const several = (...codes) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new AggregateError(codes.map((c) => Object.assign(new Error(c), { code: c })), "x"), { code: codes[0] }) });
  assert.equal(isLocalFetchFault(several("ENETUNREACH", "ENETUNREACH")), true);
  assert.equal(isLocalFetchFault(several("ENETUNREACH", "ETIMEDOUT")), false);
  assert.equal(isLocalFetchFault(several("ENETUNREACH", "ECONNRESET")), false);
  assert.equal(fetchErrorText(failed("CERT_HAS_EXPIRED", "line one\n  at path/to/file.cc:1\nline three")), "fetch failed (CERT_HAS_EXPIRED: line one)");
  for (const code of ["ECONNRESET", "ECONNREFUSED", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]) assert.equal(isLocalFetchFault(failed(code, "x")), false, code);
  assert.equal(isLocalFetchFault(new DOMException("The operation was aborted due to timeout", "TimeoutError")), false);
  assert.equal(isLocalFetchFault(new Error("boom")), false);
  assert.equal(fetchErrorText(failed("ENOTFOUND", "getaddrinfo ENOTFOUND h")), "fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND h)");
  assert.equal(fetchErrorText(failed("ECONNRESET", "read ECONNRESET")), "fetch failed: ECONNRESET");
  assert.equal(fetchErrorText(new Error("boom")), "boom");
  const text = thisMachineFault({ where: "h/api/x", error: "fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND h)", site: 200 });
  assert.match(text, /^This machine could not reach Kudu: h\/api\/x failed with fetch failed \(ENOTFOUND: getaddrinfo ENOTFOUND h\)\. .*not to Kudu.* The site answers 200\. Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time\.$/);
  // Node's AggregateError (a host with several addresses) has an empty message: the first address's is used.
  const nodeSeveral = new TypeError("fetch failed", { cause: Object.assign(new AggregateError([Object.assign(new Error("connect ENETUNREACH 2001:db8::1:443"), { code: "ENETUNREACH" }), Object.assign(new Error("connect ENETUNREACH 192.0.2.1:443"), { code: "ENETUNREACH" })]), { code: "ENETUNREACH" }) });
  assert.equal(nodeSeveral.cause.message, "");
  assert.equal(fetchErrorText(nodeSeveral), "fetch failed (ENETUNREACH: connect ENETUNREACH 2001:db8::1:443)");
});

test("the lines docs/deploy.md gives as what the script says are ones it can print: a read is given up at the limit", () => {
  const doc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "deploy.md"), "utf8");
  const lines = [...doc.matchAll(/Kudu is not answering: (\S+) (?:gave no answer in (\d+) s|answered (\d{3}) after (\d+) s)/g)];
  assert.ok(lines.length >= 2, "the doc's examples were not found");
  for (const [line, where, none, status, after] of lines) {
    const secs = Number(none ?? after);
    assert.ok(secs * 1000 <= KUDU_READ_MS, `${line}: a request is given up at ${KUDU_READ_MS / 1000} s`);
    if (none) assert.equal(secs * 1000, KUDU_READ_MS, `${line}: no answer is only after the limit`);
    const printed = kuduNotAnswering({ where, status: status ? Number(status) : null, ms: secs * 1000, site: 200 });
    assert.ok(printed.startsWith(line), `${line} is not what the script prints`);
  }
});

test("Kudu's answer to the zip: only a 2xx was taken; a definite 4xx is a refusal; the rest is unknown", () => {
  assert.equal(sendVerdict(202), "accepted");
  assert.equal(sendVerdict(200), "accepted");
  assert.equal(sendVerdict(409), "busy");
  for (const s of [400, 401, 403, 404, 413]) assert.equal(sendVerdict(s), "refused", String(s));
  for (const s of [null, 408, 429, 500, 502, 503]) assert.equal(sendVerdict(s), "unknown", String(s));
});

test("our deployment is the new record, not one that was there before the zip was sent", () => {
  const sentAt = at("2026-12-01T17:14:09Z");
  const old = record("c1faaff9", "2026-12-01T16:35:00Z");
  const ours = record("b0b13774", "2026-12-01T17:14:09.5Z", { status: 1, complete: false });
  assert.equal(pickOurDeployment([old], new Set(), sentAt), null);
  assert.equal(pickOurDeployment([old, ours], new Set(["c1faaff9"]), sentAt).id, "b0b13774");
  assert.equal(pickOurDeployment([ours], new Set(["b0b13774"]), sentAt), null);
  const newer = record("ffff0000", "2026-12-01T17:14:20Z", { status: 0, complete: false });
  assert.equal(pickOurDeployment([ours, newer], new Set(), sentAt).id, "ffff0000");
});

test("the id Kudu's 202 names is our record; other records are not taken for it while Kudu lists it", () => {
  const sentAt = at("2026-12-02T08:09:05Z");
  const ours = record("3506127d", "2026-12-02T08:09:07Z", { status: 1, complete: false });
  const other = record("ffff0000", "2026-12-02T08:09:10Z", { status: 1, complete: false });
  const temp = { ...record("3506127d", "2026-12-02T08:09:06Z", { status: 0, complete: false }), is_temp: true };
  const soon = sentAt + 10_000;
  // Named and listed: that one, though another is newer.
  assert.deepEqual(chooseOurs({ records: [other, ours], known: new Set(), sentAt, trackingId: "3506127d", now: soon }), { record: ours, how: "id" });
  // Named, not listed yet (or listed only as a temporary record): nothing, rather than the other.
  assert.deepEqual(chooseOurs({ records: [other, temp], known: new Set(), sentAt, trackingId: "3506127d", now: soon }), { record: null, how: "waiting for the id" });
  // Named and still not listed after recordGrace: the newest record since the send, as without it.
  const late = sentAt + TIMING.recordGrace;
  assert.deepEqual(chooseOurs({ records: [other], known: new Set(), sentAt, trackingId: "3506127d", now: late }), { record: other, how: "inferred" });
  // No id: the newest record since the send.
  assert.deepEqual(chooseOurs({ records: [other, ours], known: new Set(), sentAt, trackingId: null, now: soon }), { record: other, how: "inferred" });
});

test("time alone never makes a build dead: a slow build that still logs is waited for, then given up on", () => {
  const sentAt = at("2026-12-01T16:52:21Z");
  const slow = record("slow0000", "2026-12-01T16:52:21Z", { status: 1, complete: false, text: "Running oryx build..." });
  const later = (ms) => ({ record: slow, seen: true, sentAt, now: sentAt + ms, lastProgress: sentAt + ms - 20 * SECOND });
  assert.equal(judgeBuild(later(4.5 * MINUTE)).state, "building"); // the reviewer's 4.5-minute build
  assert.match(judgeBuild(later(4.5 * MINUTE)).text, /building: Running oryx build\.\.\.; last log line 20 s ago/);
  // Kudu's clock ran 2 s ahead of this machine's on 2026-12-02 ("last log line -2 s ago"): never below zero.
  const ahead = judgeBuild({ record: slow, seen: true, sentAt, now: sentAt + 16 * SECOND, lastProgress: sentAt + 18 * SECOND });
  assert.match(ahead.text, /; last log line 0 s ago/);
  const gaveUp = judgeBuild(later(TIMING.buildGiveUp + SECOND));
  assert.equal(gaveUp.state, "unknown");
  assert.equal(gaveUp.dead, false);
  // A log that cannot be read is no evidence either way.
  assert.equal(judgeBuild({ record: slow, seen: true, sentAt, now: sentAt + 10 * MINUTE }).state, "building");
});

test("a build is dead only on evidence: a vanished build record, a failure, or a zip never recorded", () => {
  const sentAt = at("2026-12-01T16:52:21Z");
  const stuck = record("dead0000", "2026-12-01T16:52:21Z", { status: 1, complete: false, text: "Running oryx build..." });

  assert.deepEqual(Object.values(judgeBuild({ record: null, seen: true, sentAt, now: sentAt + MINUTE })).slice(0, 2), ["vanished", true]);
  assert.equal(judgeBuild({ record: null, seen: false, sentAt, now: sentAt + 10 * SECOND }).state, "waiting");
  assert.match(judgeBuild({ record: null, seen: false, receiving: true, sentAt, now: sentAt + 10 * SECOND }).text, /receiving the zip \(its temporary record\)/);
  const lost = judgeBuild({ record: null, seen: false, sentAt, now: sentAt + TIMING.recordGrace + SECOND });
  assert.deepEqual([lost.state, lost.dead], ["lost", true]);
  assert.match(judgeBuild({ record: null, seen: false, receiving: true, sentAt, now: sentAt + TIMING.recordGrace + SECOND }).text, /only its temporary record/);

  const failed = judgeBuild({ record: { ...stuck, status: 3, complete: true }, seen: true, sentAt, now: sentAt + MINUTE });
  assert.deepEqual([failed.state, failed.dead], ["failed", true]);
  assert.match(failed.text, /failed \(Running oryx build\)\./);

  const done = record("b0b13774", "2026-12-01T17:14:09Z", { took: 66 * SECOND });
  assert.equal(judgeBuild({ record: done, seen: true, sentAt: at("2026-12-01T17:14:09Z"), now: at("2026-12-01T17:15:30Z") }).state, "done");
});

test("while the build's record is open nothing is dead: a stopped log or a restart is only reported", () => {
  const sentAt = at("2026-12-01T16:52:21Z");
  const stuck = record("dead0000", "2026-12-01T16:52:21Z", { status: 1, complete: false, text: "Running oryx build..." });
  const stalled = judgeBuild({ record: stuck, seen: true, sentAt, now: sentAt + 6 * MINUTE, lastProgress: sentAt + 40 * SECOND });
  assert.deepEqual([stalled.state, stalled.dead], ["suspect", false]);
  assert.match(stalled.text, /no new line for 320 s.*still open, so it is not called dead/);
  assert.equal(judgeBuild({ record: stuck, seen: true, sentAt, now: sentAt + 5 * MINUTE, lastProgress: sentAt + 40 * SECOND }).state, "building");
  // The 2026-12-01 case the other way round: a setting saved 9 seconds after Kudu took the zip.
  const changed = at("2026-12-01T16:52:30Z");
  const restarted = judgeBuild({ record: stuck, seen: true, sentAt, now: changed + MINUTE, lastProgress: sentAt + 20 * SECOND, configChangedAt: changed });
  assert.deepEqual([restarted.state, restarted.dead], ["suspect", false]);
  assert.match(restarted.text, /configuration changed at 2026-12-01T16:52:30Z, after Kudu took the zip.*may have cut the build off/);
  // Not before a minute has shown the log stopped, and not if the log moved on after the change.
  assert.equal(judgeBuild({ record: stuck, seen: true, sentAt, now: changed + 30 * SECOND, lastProgress: sentAt + 20 * SECOND, configChangedAt: changed }).state, "building");
  assert.equal(judgeBuild({ record: stuck, seen: true, sentAt, now: changed + 2 * MINUTE, lastProgress: changed + MINUTE, configChangedAt: changed }).state, "building");
  const plan = judgeBuild({ record: stuck, seen: true, sentAt, now: sentAt + 3 * MINUTE, lastProgress: sentAt + 20 * SECOND, events: [{ time: "2026-12-01T16:53:00Z", operation: "Microsoft.Web/serverfarms/write", status: "Succeeded" }] });
  assert.deepEqual([plan.state, plan.dead], ["suspect", false]);
  // Still open after 20 minutes: the run ends, nothing sent again.
  const gaveUp = judgeBuild({ record: stuck, seen: true, sentAt, now: sentAt + TIMING.buildGiveUp + SECOND, lastProgress: sentAt + 40 * SECOND });
  assert.deepEqual([gaveUp.state, gaveUp.dead], ["unknown", false]);
});

test("Kudu's temporary record is told from the build's own (#160)", () => {
  // As the live list read on 2026-12-02 at 05:26:36, newest first.
  const records = [
    { id: "2fc3af60-7707-404e-aa9b-4155f2dfd9ee", status: 1, complete: false, deployer: "OneDeploy", is_temp: false, status_text: "", received_time: "2026-12-02T05:26:34.2221763Z" },
    { id: "temp-1a2b3c4d", status: 0, complete: false, deployer: "N/A", is_temp: true, status_text: "Receiving changes.", received_time: "2026-12-02T05:26:30.17Z" },
    { id: "38ea3bad-3a9b-492d-9164-f42b67df69f3", status: 4, complete: true, deployer: "OneDeploy", is_temp: false, received_time: "2026-12-02T05:19:15.9810689Z", end_time: "2026-12-02T05:20:14.6200163Z" },
  ];
  assert.equal(isTemporary(records[1]), true);
  assert.equal(isTemporary({ id: "x", status: 0, status_text: "Receiving changes." }), true); // no id prefix or flag
  assert.equal(isTemporary({ id: "temp-0000", status: 1 }), true);
  assert.equal(isTemporary(records[0]), false);
  assert.equal(isTemporary({ id: "y", status: 0, status_text: "" }), false);
  const sentAt = at("2026-12-02T05:26:28Z");
  const known = new Set([records[2].id]);
  // Two seconds after the send only the temporary record is there: it is not our build.
  assert.equal(pickOurDeployment([records[1], records[2]], known, sentAt), null);
  assert.equal(pickOurDeployment(records, known, sentAt).id, records[0].id);
  assert.deepEqual(sinceSend(records, known, sentAt).map((d) => d.id), [records[0].id]);
});

test("above every other rule: a build since the send that is running or succeeded overrules a dead verdict", () => {
  const sentAt = at("2026-12-02T05:19:09Z");
  const known = new Set(["old"]);
  const now = at("2026-12-02T05:21:00Z");
  const temp = { id: "temp-1", status: 0, complete: false, is_temp: true, status_text: "Receiving changes.", received_time: "2026-12-02T05:19:10Z" };
  const running = { id: "b1", status: 1, complete: false, received_time: "2026-12-02T05:19:15Z" };
  const succeeded = { id: "b1", status: 4, complete: true, received_time: "2026-12-02T05:19:15Z", end_time: "2026-12-02T05:20:14Z" };
  const failed = { id: "b1", status: 3, complete: true, received_time: "2026-12-02T05:19:15Z", end_time: "2026-12-02T05:20:14Z" };
  const before = { id: "old", status: 1, complete: false, received_time: "2026-12-02T05:00:00Z" };
  assert.deepEqual(sinceOurSend({ records: [temp, running], known, sentAt, now }), { succeeded: null, running });
  assert.deepEqual(sinceOurSend({ records: [succeeded], known, sentAt, now }), { succeeded, running: null });
  assert.deepEqual(sinceOurSend({ records: [temp, failed, before], known, sentAt, now }), { succeeded: null, running: null });
  // The first build when sending again: any success since the send is ours, any open build blocks.
  assert.equal(firstBuild({ records: [succeeded], first: null, known, sentAt, now }).state, "finished");
  assert.equal(firstBuild({ records: [temp, running], first: { id: "gone" }, known, sentAt, now }).state, "open");
  assert.equal(firstBuild({ records: [temp], first: null, known, sentAt, now }).state, "gone");
  // Our first record still open, but another build since the send succeeded: that one is ours.
  const other = { id: "b2", status: 4, complete: true, received_time: "2026-12-02T05:19:20Z", end_time: "2026-12-02T05:20:30Z" };
  assert.deepEqual(firstBuild({ records: [other, running], first: running, known, sentAt, now }), { state: "finished", record: other });
});

test("before any FAILED: answers naming the commit, from an app started since the last send, are a deploy", () => {
  const sentAt = at("2026-12-02T05:26:28Z");
  const started = at("2026-12-02T05:28:45Z");
  const checks = (n, f) => Array.from({ length: n }, (_, i) => ({ at: at("2026-12-02T05:30:00Z") + i * 5 * SECOND, ...f(i) }));
  const good = judgeObserved({ checks: checks(6, () => ({ status: 200, commit: "0d59fc1", lastStart: started })), expected: "0d59fc1", sentAt });
  assert.equal(good.state, "up");
  assert.match(good.text, /Kudu's records did not show it, but the site answers 200 and says it runs 0d59fc1; the app last started at 2026-12-02T05:28:45Z, after the last zip was sent/);
  // Started before the send: the answers may be the old process's.
  const old = judgeObserved({ checks: checks(6, () => ({ status: 200, commit: "0d59fc1", lastStart: sentAt - MINUTE })), expected: "0d59fc1", sentAt });
  assert.equal(old.state, "not");
  assert.match(old.text, /^Seen just now: the site answers 200 and says it runs 0d59fc1; the app last started at .*, before the last zip was sent/);
  assert.equal(old.down, false);
  const down = judgeObserved({ checks: checks(6, () => ({ status: 503, commit: undefined, lastStart: started })), expected: "0d59fc1", sentAt });
  assert.equal(down.state, "not");
  assert.equal(down.down, true);
  assert.match(down.text, /the site answers 503 and does not say which commit it runs/);
  // Too few good answers are not steady; a commit that cannot name itself is never confirmed this way.
  assert.equal(judgeObserved({ checks: checks(2, () => ({ status: 200, commit: "0d59fc1", lastStart: started })), expected: "0d59fc1", sentAt }).state, "not");
  assert.equal(judgeObserved({ checks: checks(6, () => ({ status: 200, commit: undefined, lastStart: started })), expected: null, sentAt }).state, "not");
});

test("nothing is sent again while any build is running, ours included, whatever its log says", () => {
  const now = at("2026-12-01T17:00:00Z");
  const ours = record("ours0000", "2026-12-01T16:52:21Z", { status: 1, complete: false });
  const other = record("othr0000", "2026-12-01T16:58:00Z", { status: 1, complete: false });
  assert.equal(resendProblems({ records: [ours], now }).length, 1);
  assert.equal(resendProblems({ records: [ours, other], now }).length, 2);
  assert.deepEqual(resendProblems({ records: [], now }), []);
});

test("the first build, when sending again is considered: open, finished, ended, or gone; a late record is found", () => {
  const sentAt = at("2026-12-01T16:52:21Z");
  const open = record("ours0000", "2026-12-01T16:52:21Z", { status: 1, complete: false });
  assert.deepEqual(firstBuild({ records: [open], first: open }), { state: "open", record: open });
  const done = { ...open, status: 4, complete: true };
  assert.equal(firstBuild({ records: [done], first: open }).state, "finished");
  assert.equal(firstBuild({ records: [{ ...open, status: 3, complete: true }], first: open }).state, "ended");
  assert.equal(firstBuild({ records: [], first: open }).state, "gone");
  // Never recorded while watched (first is null), then recorded late: found by time and the ids known before.
  const old = record("old00000", "2026-12-01T16:35:00Z");
  const late = record("late0000", "2026-12-01T16:52:22Z", { status: 1, complete: false });
  assert.deepEqual(firstBuild({ records: [late, old], first: null, known: new Set(["old00000"]), sentAt }), { state: "open", record: late });
  assert.equal(firstBuild({ records: [old], first: null, known: new Set(["old00000"]), sentAt }).state, "gone");
});

function checksEvery5s(from, statuses, commit) {
  return statuses.map((status, i) => ({ at: from + i * 5 * SECOND, status, commit: typeof commit === "function" ? commit(i) : commit }));
}

test("the site counts as up only once it names the new commit, steadily", () => {
  const builtAt = at("2026-12-02T02:03:40Z");
  const now = (checks) => checks.at(-1).at;
  // The old app answering 200 is not the new one.
  const old = checksEvery5s(builtAt + SECOND, Array(80).fill(200), "c6ab3aa");
  assert.equal(judgeSite({ checks: old.slice(0, 20), builtAt, expected: "fbf3e40", now: now(old.slice(0, 20)) }).state, "wait");
  const stuck = judgeSite({ checks: old, builtAt, expected: "fbf3e40", now: now(old) });
  assert.equal(stuck.state, "unverified");
  assert.match(stuck.text, /says it runs c6ab3aa, not fbf3e40/);
  // An app from before /api/version (no commit at all) is not the new one either.
  const silent = checksEvery5s(builtAt + SECOND, Array(80).fill(200), undefined);
  assert.equal(judgeSite({ checks: silent, builtAt, expected: "fbf3e40", now: now(silent) }).state, "unverified");

  // The new commit, after a 503 while it starts.
  const fresh = checksEvery5s(builtAt + SECOND, [200, 200, 503, 503, 200, 200, 200, 200, 200], (i) => (i < 4 ? "c6ab3aa" : "fbf3e40"));
  const up = judgeSite({ checks: fresh, builtAt, expected: "fbf3e40", now: now(fresh) });
  assert.equal(up.state, "up");
  assert.match(up.text, /says it runs fbf3e40/);
  // Two good answers are not yet steady.
  assert.equal(judgeSite({ checks: fresh.slice(0, 6), builtAt, expected: "fbf3e40", now: now(fresh.slice(0, 6)) }).state, "wait");
});

test("when the site already ran the commit, only answers after the restart count", () => {
  const builtAt = at("2026-12-02T02:03:40Z");
  // The old process names the commit from the start: that proves nothing about this build.
  const same = checksEvery5s(builtAt + SECOND, Array(80).fill(200), "fbf3e40");
  assert.equal(judgeSite({ checks: same.slice(0, 10), builtAt, expected: "fbf3e40", needRestart: true, now: same[9].at }).state, "wait");
  const never = judgeSite({ checks: same, builtAt, expected: "fbf3e40", needRestart: true, now: same.at(-1).at });
  assert.equal(never.state, "unverified");
  assert.match(never.text, /ran fbf3e40 before this build too, and the restart this build causes was not seen/);
  // Without needRestart the same answers would have counted at once (the reviewer's 23 seconds).
  assert.equal(judgeSite({ checks: same.slice(0, 6), builtAt, expected: "fbf3e40", now: same[5].at }).state, "up");
  const restartedAt = builtAt + 64 * SECOND;
  const justAfter = same.filter((c) => c.at <= restartedAt + 6 * SECOND);
  assert.equal(judgeSite({ checks: justAfter, builtAt, restartedAt, expected: "fbf3e40", needRestart: true, now: justAfter.at(-1).at }).state, "wait");
  const up = judgeSite({ checks: same.slice(0, 20), builtAt, restartedAt, expected: "fbf3e40", needRestart: true, now: same[19].at });
  assert.equal(up.state, "up");
  assert.match(up.text, /restarted at 2026-12-02T02:04:44Z, after the build, and since then answers 200 and says it runs fbf3e40/);
  // After the restart the commit must still be the right one.
  const wrong = checksEvery5s(builtAt + SECOND, Array(80).fill(200), "c6ab3aa");
  assert.equal(judgeSite({ checks: wrong, builtAt, restartedAt, expected: "fbf3e40", needRestart: true, now: wrong.at(-1).at }).state, "unverified");
});

test("a commit that cannot name itself counts as up only after the app is seen restarting", () => {
  const builtAt = at("2026-12-02T02:03:40Z");
  const steady = checksEvery5s(builtAt + SECOND, Array(80).fill(200), undefined);
  const last = steady.at(-1).at;
  // Without the restart, 200s for 6 minutes prove nothing: they may be the old app's.
  const unseen = judgeSite({ checks: steady, builtAt, restartedAt: NaN, now: last });
  assert.equal(unseen.state, "unverified");
  assert.match(unseen.text, /not seen restarting/);
  // A start from before the build is the last deploy's.
  assert.equal(judgeSite({ checks: steady, builtAt, restartedAt: builtAt - MINUTE, now: last }).state, "unverified");
  // On 2026-12-02 the container started again 64 s after the build; only 200s after that count.
  const restartedAt = builtAt + 64 * SECOND;
  const justAfter = steady.filter((c) => c.at <= restartedAt + 6 * SECOND);
  assert.equal(judgeSite({ checks: justAfter, builtAt, restartedAt, now: justAfter.at(-1).at }).state, "wait");
  const up = judgeSite({ checks: steady.slice(0, 20), builtAt, restartedAt, now: steady[19].at });
  assert.equal(up.state, "up");
  assert.match(up.text, /restarted at 2026-12-02T02:04:44Z.*cannot say which commit/);

  const down = checksEvery5s(builtAt + SECOND, Array(80).fill(503), "fbf3e40");
  const verdict = judgeSite({ checks: down, builtAt, expected: "fbf3e40", now: down.at(-1).at });
  assert.equal(verdict.state, "down");
  assert.match(verdict.text, /not answered 200 steadily in 6 minutes.*last answer: 503/);
});

test("files are pruned only when git deleted them and the deployed tree lacks them in every letter case", () => {
  const deployedFiles = ["package.json", "server/app.js", "public/index.html", "public/logo.png", "public/again.txt", "public/vendor/x.LICENSE.txt"];
  const hostFiles = [
    "package.json", "server/app.js", "public/index.html", "public/again.txt", "public/vendor/x.LICENSE.txt",
    // The host ignores case: a commit renamed Logo.png to logo.png, and the host kept the old spelling.
    "public/Logo.png",
    "public/old.txt", "PUBLIC/Gone.TXT", "public/vendor/x.LICENSE",
    ".ostype", "node_modules.tar.zst", "oryx-manifest.toml", "hostingstart.html", "_del_node_modules/a.js", "node_modules/x/index.js",
    "notes.txt",
  ];
  // As `git log --no-renames --diff-filter=D` lists them: the renamed LICENSE's old path, the old
  // spelling of the logo, again.txt (deleted, then added back), and things that are Azure's.
  const deletedFiles = [
    "public/old.txt", "public/gone.txt", "public/vendor/x.LICENSE", "public/Logo.png", "public/again.txt",
    "hostingstart.html", "node_modules/x/index.js", "oryx-manifest.toml",
  ];
  const sorted = classifyHostFiles({ hostFiles, deployedFiles, deletedFiles });
  assert.deepEqual(sorted.prune, ["PUBLIC/Gone.TXT", "public/old.txt", "public/vendor/x.LICENSE"]);
  assert.deepEqual(sorted.caseOnly, ["public/Logo.png"]);
  assert.deepEqual(sorted.azure, [".ostype", "_del_node_modules/a.js", "hostingstart.html", "node_modules.tar.zst", "node_modules/x/index.js", "oryx-manifest.toml"]);
  assert.deepEqual(sorted.unknown, ["notes.txt"]);
  // Rolling back to an older commit: files from later commits are unknown to its history, so they stay.
  const rollback = classifyHostFiles({ hostFiles: ["public/new.txt", "public/index.html"], deployedFiles: ["public/index.html"], deletedFiles: [] });
  assert.deepEqual(rollback.prune, []);
  assert.deepEqual(rollback.unknown, ["public/new.txt"]);
  // A path that tries to climb out is never deleted.
  assert.deepEqual(classifyHostFiles({ hostFiles: ["public/../x"], deployedFiles: [], deletedFiles: ["public/../x"] }).prune, []);
});

test("database copies are named by time and commit; only the newest few are kept, and unfinished ones go", () => {
  const name = copyName(at("2026-12-01T16:52:21.456Z"), "cda34da1234567890");
  assert.equal(name, "calories-2026-12-01T16-52-21Z-before-cda34da.db");
  const names = [
    "calories-2026-11-30T10-00-00Z-before-aaaaaaa.db",
    "calories-2026-12-01T16-52-21Z-before-cda34da.db",
    "calories-2026-12-01T09-00-00Z-before-bbbbbbb.db",
    "calories-2026-12-01T17-00-00Z-before-ccccccc.db",
    "calories-2026-12-01T18-00-00Z-before-ddddddd.db.partial",
    "calories.db", "before.db", "notes.txt", "x.partial",
  ];
  assert.deepEqual(copiesToDelete(names, 3), ["calories-2026-11-30T10-00-00Z-before-aaaaaaa.db", "calories-2026-12-01T18-00-00Z-before-ddddddd.db.partial"]);
  assert.deepEqual(copiesToDelete(names, 1).sort(), [
    "calories-2026-11-30T10-00-00Z-before-aaaaaaa.db",
    "calories-2026-12-01T09-00-00Z-before-bbbbbbb.db",
    "calories-2026-12-01T16-52-21Z-before-cda34da.db",
    "calories-2026-12-01T18-00-00Z-before-ddddddd.db.partial",
  ]);
});

test("a copy is kept only if the database stood still while it was read", () => {
  const db = { name: "calories.db", size: 413696, mtime: "2026-12-02T02:04:48.8893864+00:00" };
  assert.deepEqual(copyWasQuiet([db], [db]), { ok: true, text: "" });
  assert.match(copyWasQuiet([db], [{ ...db, mtime: "2026-12-02T02:05:01.0000000+00:00" }]).text, /written to while/);
  assert.match(copyWasQuiet([db], [{ ...db, size: 417792 }]).text, /written to while/);
  const journal = { name: "calories.db-journal", size: 8720, mtime: db.mtime };
  assert.match(copyWasQuiet([db, journal], [db]).text, /-journal/);
  assert.match(copyWasQuiet([db], [db, journal]).text, /-journal/);
  assert.equal(copyWasQuiet([], [db]).ok, false);
});

test("the copies folder counts as private only when icacls shows this account alone, nothing inherited", () => {
  const dir = "E:\\src\\app\\.git\\deploy-backups";
  const done = "\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n";
  assert.equal(aclIsPrivate(`${dir} PC-1\\pat:(OI)(CI)(F)\r\n${done}`, dir, "PC-1\\pat"), true);
  assert.equal(aclIsPrivate(`${dir} pc-1\\PAT:(OI)(CI)(F)\r\n${done}`, dir, "PC-1\\pat"), true);
  // What the parent folder hands down, before the inheritance is removed.
  const inherited = `${dir} PC-1\\pat:(OI)(CI)(F)\r\n${" ".repeat(dir.length)} NT AUTHORITY\\Authenticated Users:(I)(OI)(CI)(M)\r\n${done}`;
  assert.equal(aclIsPrivate(inherited, dir, "PC-1\\pat"), false);
  assert.equal(aclIsPrivate(`${dir} PC-1\\pat:(I)(OI)(CI)(F)\r\n${done}`, dir, "PC-1\\pat"), false);
  assert.equal(aclIsPrivate(`${dir} BUILTIN\\Administrators:(OI)(CI)(F)\r\n${done}`, dir, "PC-1\\pat"), false);
  assert.equal(aclIsPrivate("", dir, "PC-1\\pat"), false);
  // A copy in the folder inherits from it; that is allowed for a file, never another account's entry.
  const file = `${dir}\\calories-2026-12-01T10-00-00Z-before-abcdef1.db`;
  assert.equal(aclIsPrivate(`${file} PC-1\\pat:(I)(F)\r\n${done}`, file, "PC-1\\pat", { inherited: true }), true);
  assert.equal(aclIsPrivate(`${file} PC-1\\pat:(I)(F)\r\n${" ".repeat(file.length)} BUILTIN\\Users:(R)\r\n${done}`, file, "PC-1\\pat", { inherited: true }), false);
  assert.equal(aclIsPrivate(`${file} PC-1\\pat:(I)(F)\r\n${done}`, file, "PC-1\\pat"), false);
});

test("a lock is stale when its process is gone or it is older than any run", () => {
  const now = at("2026-12-02T12:00:00Z");
  const held = { pid: 77, since: "2026-12-02T11:50:00.000Z" };
  assert.equal(lockIsStale({ held, alive: true, now }), false);
  assert.equal(lockIsStale({ held, alive: false, now }), true);
  assert.equal(lockIsStale({ held, alive: true, now: now + 3 * 60 * MINUTE }), true);
  assert.equal(lockIsStale({ held: null, alive: false, now }), true);
  assert.equal(lockIsStale({ held: { pid: "x", since: "y" }, alive: true, now }), true);
});

test("a token never reaches the screen", () => {
  const token = "eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.secret.part";
  assert.equal(redact(`Authorization: Bearer ${token} and again ${token}`, [token]), "Authorization: Bearer [redacted] and again [redacted]");
  assert.equal(redact("nothing here", [token, "", null]), "nothing here");
  assert.equal(redact("abc", ["abc"]), "abc"); // too short to be a secret; not blanked
});

test("the command line", () => {
  assert.deepEqual(parseArgs([]), {
    dryRun: false, allowDirty: false, allowOtherCommit: false, siteDownOk: false, unknownConfigTimeOk: false,
    skipBackup: false, byteCopy: false, keep: 3, prune: true, help: false,
  });
  const f = parseArgs(["--dry-run", "--allow-dirty", "--allow-other-commit", "--site-down-ok", "--unknown-config-time-ok", "--skip-backup", "--byte-copy", "--keep", "5", "--no-prune"]);
  assert.deepEqual(f, {
    dryRun: true, allowDirty: true, allowOtherCommit: true, siteDownOk: true, unknownConfigTimeOk: true,
    skipBackup: true, byteCopy: true, keep: 5, prune: false, help: false,
  });
  assert.throws(() => parseArgs(["--keep", "0"]), /--keep takes/);
  assert.throws(() => parseArgs(["--keep"]), /--keep takes/);
  assert.throws(() => parseArgs(["--clean"]), /Unknown argument: --clean/);
});

test("the script starts, shows its help, and refuses a flag it does not know, without Azure", () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "deploy.mjs");
  const help = spawnSync(process.execPath, [script, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--dry-run/);
  assert.match(help.stdout, /130 stopped with Ctrl-C/);
  const bad = spawnSync(process.execPath, [script, "--clean"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /Refused\. Nothing was sent:\n {2}- Unknown argument: --clean/);
});

test("a backup request's name is the one form the server acts on (#129)", async () => {
  const { REQUEST_NAME, requestTime } = await import("../server/backup-requests.js");
  const now = at("2026-12-02T10:03:32.789Z");
  const id = requestId(now, "1a2b3c4d");
  assert.equal(id, "deploy-20261202T100332Z-1a2b3c4d");
  // The script's name and the server's pattern are one contract: the server reads back the time.
  assert.match(`${id}.request`, REQUEST_NAME);
  assert.equal(requestTime(`${id}.request`), at("2026-12-02T10:03:32Z"));
  assert.throws(() => requestId(now, "../x"), /8 hex digits/);
});

test("the app's answer to a backup request is believed only when whole, well formed and taken after the request (#129)", () => {
  const askedAt = at("2026-12-02T10:03:32Z");
  assert.deepEqual(readBackupAnswer('{"stored":true,"name":"calories-2026-12-02T10-03-47Z.db","bytes":458752}', askedAt), {
    ok: true, name: "calories-2026-12-02T10-03-47Z.db", bytes: 458752, takenAt: at("2026-12-02T10:03:47Z"),
  });
  // Clocks may differ by up to 30 s: a backup named 20 s before the request still counts, 40 s does not.
  assert.equal(readBackupAnswer('{"stored":true,"name":"calories-2026-12-02T10-03-12Z.db","bytes":1}', askedAt).ok, true);
  assert.match(readBackupAnswer('{"stored":true,"name":"calories-2026-12-02T10-02-52Z.db","bytes":1}', askedAt).text, /taken before the request/);
  assert.match(readBackupAnswer('{"stored":false,"error":"Blob storage refused the backup (HTTP 403)."}', askedAt).text, /^The app's backup failed: Blob storage refused the backup \(HTTP 403\)\.$/);
  for (const text of [
    "<html>", "null", "{}", '{"stored":true}', '{"stored":true,"name":"../calories.db","bytes":1}',
    '{"stored":true,"name":"calories-2026-12-02T10-03-47Z.db","bytes":0}', '{"stored":true,"name":"calories-2026-12-02T10-03-47Z.db","bytes":"1"}',
    '{"stored":"yes","name":"calories-2026-12-02T10-03-47Z.db","bytes":1}',
  ]) assert.equal(readBackupAnswer(text, askedAt).ok, false, text);
  assert.match(readBackupAnswer("<html>", askedAt).text, /could not be read/);
  // An error from the app is printed safely.
  assert.match(readBackupAnswer(JSON.stringify({ stored: false, error: "a\u001b[2Jb" }), askedAt).text, /a\?\[2Jb$/);
});

test("the container listing is read for backups' names and sizes, and the next page's marker (#129)", () => {
  const xml = '<?xml version="1.0" encoding="utf-8"?><EnumerationResults><Blobs>' +
    "<Blob><Name>calories-2026-12-02T10-06-38Z.db</Name><VersionId>x</VersionId><Properties><Creation-Time>Wed, 02 Dec 2026 10:06:43 GMT</Creation-Time><Content-Length>458752</Content-Length></Properties></Blob>" +
    "<Blob><Name>notes.txt</Name><Properties><Content-Length>3</Content-Length></Properties></Blob>" +
    "<Blob><Name>calories-2026-12-02T08-12-06Z.db</Name><Properties><Content-Length>458752</Content-Length></Properties></Blob>" +
    "</Blobs><NextMarker>2!abc</NextMarker></EnumerationResults>";
  assert.deepEqual(readBlobList(xml), {
    blobs: [
      { name: "calories-2026-12-02T10-06-38Z.db", bytes: 458752, takenAt: at("2026-12-02T10:06:38Z") },
      { name: "calories-2026-12-02T08-12-06Z.db", bytes: 458752, takenAt: at("2026-12-02T08:12:06Z") },
    ],
    next: "2!abc",
  });
  assert.deepEqual(readBlobList("<EnumerationResults><Blobs /><NextMarker /></EnumerationResults>"), { blobs: [], next: "" });
});

test("the copy through the app needs the app to take requests and the container to be readable, unless told otherwise (#129)", () => {
  const fine = { takesRequests: true, container: { newest: null } };
  assert.deepEqual(checkBackupPath(fine), []);
  assert.match(checkBackupPath({ ...fine, takesRequests: false })[0], /does not take backup requests.*--byte-copy/);
  assert.match(checkBackupPath({ ...fine, container: { error: "blob.test/backups answered 403" } })[0], /could not be read \(blob\.test\/backups answered 403\).*--byte-copy/);
  const broken = { takesRequests: false, container: { error: "x" } };
  assert.equal(checkBackupPath(broken).length, 2);
  assert.deepEqual(checkBackupPath(broken, { byteCopy: true }), []);
  assert.deepEqual(checkBackupPath(broken, { skipBackup: true }), []);
  assert.equal(parseArgs(["--byte-copy"]).byteCopy, true);
  assert.equal(parseArgs([]).byteCopy, false);
});

test("a succeeded record not marked complete is a build that succeeded since the send (#174, the reviewer's E2)", () => {
  const sentAt = at("2026-12-02T10:03:32Z");
  const now = at("2026-12-02T10:05:00Z");
  const doneOpen = { id: "d", status: 4, complete: false, received_time: "2026-12-02T10:03:38Z", end_time: "2026-12-02T10:04:28Z" };
  assert.deepEqual(sinceOurSend({ records: [doneOpen], known: new Set(), sentAt, now }), { succeeded: doneOpen, running: null });
  assert.deepEqual(firstBuild({ records: [doneOpen], first: doneOpen, known: new Set(), sentAt, now }), { state: "finished", record: doneOpen });
});

test("a failure lists build records as Kudu has them, and a value from Kudu is printed safely (#174)", () => {
  const named = new Set(["b1"]);
  assert.equal(
    describeRecord({ id: "b1", status: 3, complete: true, status_text: "Build failed.", received_time: "2026-12-02T10:03:38Z", end_time: "2026-12-02T10:04:28Z" }, named),
    "b1: received 2026-12-02T10:03:38Z, failed (Build failed.), ended at 2026-12-02T10:04:28Z; the record Kudu's 202 named",
  );
  assert.equal(describeRecord({ id: "o", status: 1, complete: false, received_time: "2026-12-02T10:03:40Z" }), "o: received 2026-12-02T10:03:40Z, building, still open");
  assert.equal(describeRecord({ id: "n", status: 4, complete: true, received_time: "2026-12-02T10:03:40Z" }), "n: received 2026-12-02T10:03:40Z, succeeded, ended, with no end time");
  assert.equal(printable("a\u001b[2Jb\nc"), "a?[2Jb?c");
  assert.equal(printable("x".repeat(250)), `${"x".repeat(200)}…`);
  assert.equal(printable(undefined), "");
});

test("the checks say how far HEAD is from what the site runs, in every direction (#174)", () => {
  assert.equal(siteDistance({ running: "dd68e97", known: true, ahead: 3, behind: 0 }), "HEAD is 3 commits after what the site runs (dd68e97).");
  assert.equal(siteDistance({ running: "dd68e97", known: true, ahead: 1, behind: 0 }), "HEAD is 1 commit after what the site runs (dd68e97).");
  assert.equal(siteDistance({ running: "dd68e97", known: true, ahead: 0, behind: 0 }), "HEAD is the commit the site runs (dd68e97): this deploy sends it again.");
  assert.equal(siteDistance({ running: "dd68e97", known: true, ahead: 0, behind: 2 }), "HEAD is 2 commits before what the site runs (dd68e97): deploying it rolls the site back.");
  assert.match(siteDistance({ running: "dd68e97", known: true, ahead: 1, behind: 2 }), /have parted: HEAD has 1 commit that commit lacks, and lacks 2 commits of its/);
  assert.match(siteDistance({ running: "abcdef0", known: false }), /not in this clone's history/);
});

test("a verdict the heartbeat quotes loses the ages it was written with", () => {
  assert.equal(withoutAges("building: Running oryx build...; last log line 0 s ago"), "building: Running oryx build...");
  assert.equal(withoutAges("building; last log line -2 s ago"), "building");
  assert.equal(
    withoutAges("The app started at 2026-12-02T12:03:27Z, 43 s ago: something restarted it."),
    "The app started at 2026-12-02T12:03:27Z: something restarted it.",
  );
  assert.equal(
    withoutAges("Deployment abc, received at 2026-12-02T12:00:00Z (3 min ago), is still running."),
    "Deployment abc, received at 2026-12-02T12:00:00Z, is still running.",
  );
  assert.equal(withoutAges("the app is backing up"), "the app is backing up");
});

test("a failed or succeeded status is an ended record, marked complete or not", () => {
  const now = at("2026-12-02T05:21:00Z");
  const failedOpen = { id: "f", status: 3, complete: false, received_time: "2026-12-02T05:19:15Z" };
  const doneOpen = { id: "d", status: 4, complete: false, received_time: "2026-12-02T05:19:15Z", end_time: "2026-12-02T05:20:14Z" };
  const building = { id: "b", status: 1, complete: false, received_time: "2026-12-02T05:19:15Z" };
  assert.equal(ended(failedOpen), true);
  assert.equal(ended(doneOpen), true);
  assert.equal(ended(building), false);
  assert.equal(inProgress(failedOpen, now), false);
  assert.equal(inProgress(building, now), true);
  // Neither blocks a deploy as "still running".
  assert.deepEqual(checkDeployments([failedOpen], now).problems.filter((p) => /still running/.test(p)), []);
  // And the watch reads them as what they are.
  const sentAt = at("2026-12-02T05:19:09Z");
  assert.equal(judgeBuild({ record: failedOpen, seen: true, sentAt, now }).state, "failed");
  assert.equal(judgeBuild({ record: doneOpen, seen: true, sentAt, now }).state, "done");
  assert.deepEqual(sinceOurSend({ records: [failedOpen], known: new Set(), sentAt, now }), { succeeded: null, running: null });
});

test("an explicit is_temp is believed", () => {
  assert.equal(isTemporary({ id: "x", status: 0, status_text: "Receiving changes.", is_temp: false }), false);
  assert.equal(isTemporary({ id: "temp-1", status: 1, is_temp: false }), false);
  assert.equal(isTemporary({ id: "y", status: 1, is_temp: true }), true);
  assert.equal(isTemporary({ id: "temp-1", status: 1 }), true); // no flag: the id decides
});

test("a zip never seen as a build record is reported as seen, not guessed at", () => {
  const sentAt = at("2026-12-02T05:19:09Z");
  const lost = judgeBuild({ record: null, seen: false, receiving: true, sentAt, now: sentAt + TIMING.recordGrace + 6 * SECOND });
  assert.equal(lost.text, "Kudu has listed no build record for the zip 126 s after it was sent (only its temporary record).");
});

test("the first build is open when an older build since the send runs, though the newest has ended", () => {
  // The reviewer's N13.
  const sentAt = at("2026-12-02T05:19:09Z");
  const now = at("2026-12-02T05:21:00Z");
  const older = { id: "b1", status: 1, complete: false, received_time: "2026-12-02T05:19:15Z" };
  const newerFailed = { id: "b2", status: 3, complete: true, received_time: "2026-12-02T05:19:40Z", end_time: "2026-12-02T05:20:00Z" };
  assert.deepEqual(firstBuild({ records: [newerFailed, older], first: null, known: new Set(), sentAt, now }), { state: "open", record: older });
});

test("the site look measures from the last zip Kudu may have taken, or the build's end if later", () => {
  // The reviewer's N15 and N16.
  const sends = [{ sentAt: 100, taken: true }, { sentAt: 200, taken: true }, { sentAt: 300, taken: false }];
  assert.deepEqual(lookSince({ sends }), { sentAt: 200, since: "the last zip was sent" }); // the last taken, not the first, not the refused
  assert.deepEqual(lookSince({ sends, builtAt: 250 }), { sentAt: 250, since: "the build ended" });
  assert.deepEqual(lookSince({ sends, builtAt: 150 }), { sentAt: 200, since: "the last zip was sent" });
  assert.ok(Number.isNaN(lookSince({ sends: [{ sentAt: 100, taken: false }] }).sentAt));
});
