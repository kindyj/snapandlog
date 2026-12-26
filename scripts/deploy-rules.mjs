// The decisions scripts/deploy.mjs makes, kept apart from anything that talks to Azure, git or
// the disk, so that test/deploy.test.js can check each one with made-up inputs.
//
// Kudu's deployment records (GET https://snapandlog.scm.azurewebsites.net/api/deployments) are
// read as they come back: { id, status, status_text, complete, received_time, start_time,
// end_time, ... }, where status is 0 pending, 1 building, 2 deploying, 3 failed, 4 succeeded.
// Times are milliseconds since 1970 unless a name says otherwise.

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const TIMING = {
  // A setting change restarts the app and Kudu, its build service, with it. A deploy sent while
  // Kudu restarts is cut off mid-build (2026-11-30, and 2026-12-01 at 16:52 UTC: the setting was
  // written 9 seconds before the deploy). Wait this long after one, or after the app starts.
  quietAfterConfig: 5 * MINUTE,
  // Another deployment that finished this recently is still restarting the app.
  quietAfterDeploy: 2 * MINUTE,
  // An unfinished record older than this is a dead build left behind, not one still running.
  // The 16:52 build stayed at "Running oryx build..." until Kudu dropped it.
  leftover: 30 * MINUTE,
  // The activity log showed events 60 to 146 seconds late (submissionTimestamp less
  // eventTimestamp, four events of 2026-12-01 and 02). The last look before sending waits until
  // this long after the checks began, so anything that happened before them is in the log.
  activityDelay: 150 * SECOND,
  // Kudu makes the record as soon as it takes the zip; with none by then, the zip was not taken.
  recordGrace: 2 * MINUTE,
  // A build whose log has had no new line for this long is taken to be dead. In all ten builds
  // of 2026-12-01 and 02 (93 to 106 log lines each) the longest silence was 43 seconds, and the
  // builds took 37 to 68 seconds. Even so, a dead build is sent again only once Kudu's record
  // of it has ended or gone (see firstBuild).
  stalled: 5 * MINUTE,
  // A build still going after this long is not resent and not waited for: the run ends, exit 2.
  buildGiveUp: 20 * MINUTE,
  // How long to wait for Azure to be ready before sending the zip once more.
  resendWait: 10 * MINUTE,
  // The site counts as up after this many good answers in a row, over at least this long.
  healthyStreak: 3,
  healthySpan: 20 * SECOND,
  // How long after the build the site may take to show the new commit before the run fails.
  siteDeadline: 6 * MINUTE,
  // While a build is suspect, a site that has not answered 200 for this long ends the run: deploy
  // by hand (the #75 case: a cut-off build, the app crash-looping on missing packages).
  siteDownLimit: 2 * MINUTE,
  // A build record missing from one list read is not gone: it must be missing from two reads in
  // a row, this far apart (an empty list came back once mid-build on the reviewer's fake).
  missGap: 5 * SECOND,
  // No loop that watches goes longer than this without saying something.
  heartbeat: MINUTE,
  // Kudu not answering for this long while a build is watched ends the watch.
  kuduSilence: 10 * MINUTE,
  // This machine's clock may be this far off Azure's.
  clockSkew: 30 * SECOND,
  // How long the running app has to take a backup request (it looks every 15 s; #129), and to
  // answer one it took. A request not taken in time is withdrawn, and the deploy refuses.
  requestPickup: 2 * MINUTE,
  backupWait: 10 * MINUTE,
  // A lock older than this is stale even if its process number is in use (numbers are reused).
  lockStale: 2 * 60 * MINUTE,
};

export const STATUS_WORDS = { 0: "pending", 1: "building", 2: "deploying", 3: "failed", 4: "succeeded" };

/** Reads a time from Kudu or Azure: any number of fraction digits, with or without the Z. */
export function parseTime(text) {
  if (typeof text !== "string" || !text) return NaN;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/.exec(text.trim());
  if (!m) return NaN;
  const ms = (m[2] ?? "").padEnd(3, "0").slice(0, 3);
  return Date.parse(`${m[1]}.${ms}${m[3] ?? "Z"}`); // Azure's lastModifiedTimeUtc has no zone; it is UTC
}

/** 2026-12-01T16:52:21Z: a time as this script prints it. */
export function utc(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z") : "an unknown time";
}

function ago(ms) {
  const s = Math.round(ms / SECOND);
  return s < 120 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
}

const short = (id) => String(id).slice(0, 8);

/** The working tree and the commit. Each problem says how to get past it. */
export function checkGit({ dirty, head, originMain, behind, ahead }, flags = {}) {
  const problems = [];
  if (dirty.length && !flags.allowDirty) {
    problems.push(
      `The working tree has changes git has not committed (${dirty.length} file${dirty.length === 1 ? "" : "s"}, ` +
      `first: ${dirty[0]}). The deploy is of the commit, not the files on disk. ` +
      `Commit or remove them, or pass --allow-dirty.`,
    );
  }
  if (head !== originMain && !flags.allowOtherCommit) {
    const where = ahead && behind ? `${ahead} ahead of and ${behind} behind`
      : ahead ? `${ahead} ahead of` : behind ? `${behind} behind` : "different from";
    problems.push(
      `HEAD (${head.slice(0, 7)}) is ${where} origin/main (${originMain.slice(0, 7)}). The live site runs what ` +
      `main has. Check out origin/main, or pass --allow-other-commit (to roll back, for one; read "Do not roll back" in docs/deploy.md first).`,
    );
  }
  return problems;
}

/** Whether a record is a build still running: unfinished, and not old enough to be a leftover. */
export function inProgress(record, now, timing = TIMING) {
  return !ended(record) && now - parseTime(record.received_time) < timing.leftover;
}

/**
 * Whether a record has ended: Kudu marked it complete, or its status says it failed (3) or
 * succeeded (4) whether or not it is marked complete. Kudu's public source marks a failed record
 * complete; a status 3 left incomplete must still not count as running.
 */
export function ended(record) {
  return Boolean(record.complete) || Number(record.status) === 3 || Number(record.status) === 4;
}

/** Whether another deployment is running or has just finished. */
export function checkDeployments(records, now, timing = TIMING) {
  const problems = [];
  const notes = [];
  for (const d of records) {
    if (ended(d)) continue;
    const received = parseTime(d.received_time);
    const what = `${STATUS_WORDS[d.status] ?? `status ${d.status}`}${d.status_text ? `: ${d.status_text}` : ""}`;
    if (inProgress(d, now, timing)) {
      problems.push(`Deployment ${short(d.id)}, received at ${utc(received)} (${ago(now - received)}), is still running (${what}). Wait for it to finish.`);
    } else {
      notes.push(`Deployment ${short(d.id)}, received at ${utc(received)}, never finished (${what}). It is taken to be a dead build left behind.`);
    }
  }
  const ends = records.filter(ended).map((d) => parseTime(d.end_time)).filter(Number.isFinite);
  const last = ends.length ? Math.max(...ends) : NaN;
  if (now - last < timing.quietAfterDeploy) {
    problems.push(`A deployment finished at ${utc(last)}, ${ago(now - last)}, and the app may still be restarting. Try again after ${utc(last + timing.quietAfterDeploy)}.`);
  } else if (Number.isFinite(last)) {
    notes.push(`The last deployment finished at ${utc(last)} (${ago(now - last)}).`);
  }
  return { problems, notes };
}

// Activity-log operations that restart the app, and Kudu with it: on the web app, and on its plan
// (asp-certdrill, in resource group Database, shared with other apps), whose changes restart every
// app on it. The log records only writes, deletes and actions, never reads.
const RESTARTS = [
  "Microsoft.Web/sites/config/write",
  "Microsoft.Web/sites/write",
  "Microsoft.Web/sites/restart/action",
  "Microsoft.Web/sites/stop/action",
  "Microsoft.Web/sites/start/action",
  "Microsoft.Web/serverfarms/write",
  "Microsoft.Web/serverfarms/restartSites/action",
  "Microsoft.Web/serverfarms/delete",
];

/** The restarting operations among activity-log entries, the latest of each, at or after `since`. */
export function restartEvents(events, since) {
  const latest = new Map();
  for (const e of events) {
    const at = parseTime(e.time);
    if (!RESTARTS.includes(e.operation) || e.status === "Failed" || !(at >= since)) continue;
    latest.set(e.operation, Math.max(at, latest.get(e.operation) ?? 0)); // a Started and a Succeeded each
  }
  return [...latest].map(([operation, at]) => ({ operation, at }));
}

/**
 * Whether the app is settled: running, its configuration not changed lately, its container not
 * started lately, and no restart in the activity log lately.
 *   lastModified: the web app's lastModifiedTimeUtc, which a setting change moved at once
 *     (2026-12-02 01:46:33, in it and in the activity log) and a deploy did not.
 *   lastStart: when the app's container last started (site/wwwroot/node_modules, which its start
 *     script makes again each time), or NaN when it cannot be seen.
 *   events: activity-log entries, which arrive 1 to 2.5 minutes late.
 */
export function checkQuiet({ state, lastModified, lastStart = NaN, events = [] }, now, flags = {}, timing = TIMING) {
  const problems = [];
  const notes = [];
  if (state !== "Running") {
    problems.push(`The web app is ${state || "in an unknown state"}, not Running. Someone may be putting a backup back (docs/backups.md). Find out before deploying.`);
  }
  const changed = parseTime(lastModified);
  if (!Number.isFinite(changed)) {
    if (!flags.unknownConfigTimeOk) {
      problems.push(`Azure did not say when the app's configuration last changed (lastModifiedTimeUtc: ${JSON.stringify(lastModified ?? null)}), so the guard against deploying into a restart cannot be checked. Pass --unknown-config-time-ok only if you know no setting changed in the last 5 minutes.`);
    } else {
      notes.push("When the app's configuration last changed is not known (--unknown-config-time-ok).");
    }
  } else if (now - changed < timing.quietAfterConfig) {
    problems.push(`The app's configuration changed at ${utc(changed)}, ${ago(now - changed)}. That restarts the app and its build service, and a deploy sent meanwhile is cut off mid-build. Try again after ${utc(changed + timing.quietAfterConfig)}.`);
  } else {
    notes.push(`The app's configuration last changed at ${utc(changed)} (${ago(now - changed)}).`);
  }
  if (now - lastStart < timing.quietAfterConfig) {
    // An app that cannot start (a cut-off build, #75) is restarted again and again, so with the
    // site down this rule would stop the very deploy that fixes it. --site-down-ok waives it;
    // the configuration time and the activity log still guard against a restart of Kudu.
    if (flags.siteDownOk) notes.push(`The app started at ${utc(lastStart)}, ${ago(now - lastStart)}; with the site down (--site-down-ok) that does not stop the deploy.`);
    else problems.push(`The app started at ${utc(lastStart)}, ${ago(now - lastStart)}: something restarted it. Try again after ${utc(lastStart + timing.quietAfterConfig)}, or pass --site-down-ok if the site is down and this deploy is the fix.`);
  } else if (Number.isFinite(lastStart)) {
    notes.push(`The app last started at ${utc(lastStart)} (${ago(now - lastStart)}).`);
  }
  for (const { operation, at } of restartEvents(events, now - timing.quietAfterConfig)) {
    problems.push(`${operation.replace("Microsoft.Web/", "")} at ${utc(at)}, ${ago(now - at)} (activity log). Try again after ${utc(at + timing.quietAfterConfig)}.`);
  }
  return { problems, notes };
}

/**
 * This machine's clock against Azure's (skew is ours less theirs, from a Date header). Every wait
 * here compares the two, so a clock far off would end them early or late.
 */
export function checkClock(skew, timing = TIMING) {
  if (!Number.isFinite(skew)) return ["Could not read Azure's clock (no Date header from Kudu)."];
  if (Math.abs(skew) <= timing.clockSkew) return [];
  return [`This machine's clock is ${Math.round(Math.abs(skew) / SECOND)} s ${skew > 0 ? "ahead of" : "behind"} Azure's, and every wait here compares the two. Set the clock (w32tm /resync), then try again.`];
}

/** The live site before the deploy. */
export function checkSite(status, flags = {}) {
  if (status === 200) return [];
  if (flags.siteDownOk) return [];
  return [`https://snapandlog.com/ answered ${status ?? "nothing"} instead of 200 before anything was sent. If the site is down and this deploy is the fix, pass --site-down-ok.`];
}

/** How long a request to Kudu may take before it counts as no answer (unless its caller sets another). */
export const KUDU_READ_MS = 30_000;

/**
 * The code a failed fetch carries in its `cause` (Node's fetch throws TypeError "fetch failed" and
 * puts the reason there), or "".
 */
function fetchCode(e) {
  return typeof e?.cause?.code === "string" ? e.cause.code : "";
}

// A fetch that fails with one of these never got as far as Kudu: this machine has no name for the
// address, no route to it, or does not trust the certificate it was shown. Other TLS failures
// (a refused handshake, an answer that is not TLS) are the server's doing and are not listed.
const LOCAL_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ENETUNREACH", "ENETDOWN"]);
const CERT_CODES = /^(CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(VERIFY|GET)_|ERR_TLS_CERT_)/;
const localCode = (code) => LOCAL_CODES.has(code) || CERT_CODES.test(code);

/**
 * Whether a failed fetch points at this machine (DNS, no route, a certificate it does not trust)
 * rather than at the server it asked. A host with several addresses fails with an AggregateError
 * whose own code is the first address's: then every address must have failed that way, or a
 * timeout or reset on another one would be blamed on this machine.
 */
export function isLocalFetchFault(e) {
  const sub = e?.cause?.errors;
  if (Array.isArray(sub) && sub.length) return sub.every((x) => localCode(typeof x?.code === "string" ? x.code : ""));
  return localCode(fetchCode(e));
}

/** What a failed fetch says: "fetch failed" alone says nothing, so the reason in its cause is added. */
export function fetchErrorText(e) {
  const code = fetchCode(e);
  if (!code) return e.message;
  if (!isLocalFetchFault(e)) return `${e.message}: ${code}`;
  // An AggregateError (a host with several addresses) has an empty message: its first address's is used.
  // A cause's message can run over several lines (OpenSSL's does): one line is printed.
  const said = String(e.cause.message || e.cause.errors?.[0]?.message || "");
  return `${e.message} (${code}: ${said.split(/\r?\n/)[0].trim()})`;
}

/**
 * What a run says when Kudu gives no answer, or a 5xx, before anything is sent (#245). On
 * 2026-12-03 Kudu answered 500 after 43 s, or nothing within 30, for hours while the site
 * answered 200, and each run ended in a bare TimeoutError stack trace. Josh's rule (2026-12-06):
 * wait and report, while the site is up. `where` is the address as printed, `status` Kudu's
 * answer (null for none), `ms` how long the request took, `error` the request's own error when
 * there was no answer, and `site` what https://snapandlog.com/ answered just after (null for
 * nothing). A request is given up at KUDU_READ_MS, so an answer that slow is printed as no answer.
 * With the site not answering 200 the rule does not apply: the wait is not advised.
 */
export function kuduNotAnswering({ where, status = null, ms, error = "", site = null }) {
  const took = `${Math.round(ms / SECOND)} s`;
  const how = status ? `answered ${status} after ${took}` : `gave no answer in ${took}${error ? ` (${error})` : ""}`;
  const next = site === 200
    ? "Try again over about an hour; if Kudu still does not answer, write what was seen on an issue and stop. "
    : "The site is not answering 200 either, and waiting about an hour is for a site that is up: tell Josh now. ";
  return `Kudu is not answering: ${where} ${how}. The site answers ${site ?? "nothing"}. ${next}` +
    "Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time " +
    '(docs/deploy.md, "When Kudu is not answering").';
}

/**
 * What a run says when a request to Kudu, or the body of its answer, failed with a fault that
 * points at this machine (isLocalFetchFault): the fault is usually this machine's, so nothing is
 * said about Kudu. The codes can also come from
 * Azure's side (a DNS failure upstream, a lapsed certificate on Kudu's host), so the line keeps the
 * rule of "When Kudu is not answering": no restart, rescale or setting change unless Josh says so.
 * `error` is fetchErrorText of the failure.
 */
export function thisMachineFault({ where, error, site = null }) {
  return `This machine could not reach Kudu: ${where} failed with ${error}. That points to this machine's network, DNS or TLS, not to Kudu: ` +
    `check them, then run again. The site answers ${site ?? "nothing"}. ` +
    "Do not restart the app, restart or rescale the plan, or change a setting to bring Kudu back unless Josh says so at the time.";
}

/**
 * What Kudu's answer to the zip means: accepted (it took it), busy (another deployment holds
 * it: nothing was taken), refused (a definite no: nothing was taken), or unknown (no answer, a
 * 5xx, 408 or 429: it may or may not have been taken, so the deployments list decides).
 */
export function sendVerdict(status) {
  if (status === 200 || status === 202) return "accepted";
  if (status === 409) return "busy";
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "refused";
  return "unknown";
}

/**
 * The name of a backup request (#129): deploy-20261202T100332Z-1a2b3c4d. The server acts only on
 * a name of exactly this form, with the time in it within 10 minutes of its own clock
 * (server/backup-requests.js, REQUEST_NAME).
 */
export function requestId(now, hex) {
  if (!/^[0-9a-f]{8}$/.test(hex)) throw new Error("A backup request's id ends in 8 hex digits.");
  return `deploy-${new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, "")}-${hex}`;
}

// calories-2026-12-02T10-06-38Z.db: a backup as server/backup.js names it, by when it was taken.
const BACKUP_NAME = /^calories-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.db$/;
const backupTakenAt = (name) => {
  const m = BACKUP_NAME.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : NaN;
};

/**
 * The app's answer to a backup request, as server/backup-requests.js writes it. ok with the
 * backup's name, size and time only when it says the backup was stored, in the form expected,
 * and taken after the request (allowing for the clocks); otherwise ok: false and why.
 */
export function readBackupAnswer(text, askedAt, timing = TIMING) {
  let a;
  try {
    a = JSON.parse(text);
  } catch {
    return { ok: false, text: "The app's answer to the backup request could not be read." };
  }
  if (a?.stored === false) return { ok: false, text: `The app's backup failed: ${printable(a.error, 300)}` };
  if (a?.stored !== true || typeof a.name !== "string" || !BACKUP_NAME.test(a.name) || !Number.isSafeInteger(a.bytes) || a.bytes <= 0) {
    return { ok: false, text: "The app's answer to the backup request is not in the form expected." };
  }
  const takenAt = backupTakenAt(a.name);
  if (takenAt < askedAt - timing.clockSkew) {
    return { ok: false, text: `The backup the app named, ${a.name}, was taken before the request (${utc(askedAt)}).` };
  }
  return { ok: true, name: a.name, bytes: a.bytes, takenAt };
}

/**
 * Blob Storage's List Blobs answer, read for what is needed: each backup's name and size, and
 * the marker of the next page ("" when there is none). Only names of backups count.
 */
export function readBlobList(xml) {
  const text = String(xml ?? "");
  const blobs = [];
  for (const [, inner] of text.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
    const name = /<Name>([^<]*)<\/Name>/.exec(inner)?.[1] ?? "";
    const bytes = Number(/<Content-Length>(\d+)<\/Content-Length>/.exec(inner)?.[1]);
    if (BACKUP_NAME.test(name) && Number.isSafeInteger(bytes)) blobs.push({ name, bytes, takenAt: backupTakenAt(name) });
  }
  const next = /<NextMarker>([^<]*)<\/NextMarker>/.exec(text)?.[1] ?? "";
  return { blobs, next };
}

/**
 * Whether the database can be copied through the running app, judged in the checks (#129): the
 * app takes requests (its data/backup-requests folder is there) and this account can read the
 * backups container. --byte-copy and --skip-backup need neither.
 */
export function checkBackupPath({ takesRequests, container }, flags = {}) {
  if (flags.skipBackup || flags.byteCopy) return [];
  const problems = [];
  if (!takesRequests) {
    problems.push(`The running app does not take backup requests: there is no data/backup-requests on the host (an app from before #129, or one with backups off). ${BYTE_COPY_ADVICE}`);
  }
  if (container.error) problems.push(`The backups container could not be read (${container.error}). ${BYTE_COPY_ADVICE}`);
  return problems;
}

/** What to do when the copy through the app cannot be made or confirmed. */
export const BYTE_COPY_ADVICE = "To deploy all the same, pass --byte-copy (a copy of the file's bytes through Kudu, as before #129) or --skip-backup.";

/**
 * Whether a record is Kudu's temporary one. When Kudu takes a zip it first makes a record of its
 * own ("Receiving changes.", status 0, deployer N/A; in its public source an id beginning "temp-"
 * and is_temp true), then, a few seconds later, the record of the build itself (deployer
 * OneDeploy, a new id and a later received time), and deletes the temporary one when the build
 * ends. Seen live on 2026-12-02 (#160): sent 05:26:28, temporary record received 05:26:30,
 * build record 05:26:34, the temporary one gone by 05:28:08. The temporary record carries no
 * build; its going is not a build dying.
 */
export function isTemporary(record) {
  if (typeof record.is_temp === "boolean") return record.is_temp; // Kudu says so: believe it
  return /^temp-/i.test(String(record.id)) ||
    (Number(record.status) === 0 && /^receiving changes/i.test(String(record.status_text ?? "")));
}

/**
 * The build records, never temporary ones, received at or after a send: not among the ids
 * known before it, and received no earlier than 2 minutes before it (clocks differ). Newest first.
 */
export function sinceSend(records, knownIds, sentAt) {
  return records
    .filter((d) => !isTemporary(d) && !knownIds.has(d.id) && parseTime(d.received_time) >= sentAt - 2 * MINUTE)
    .sort((a, b) => parseTime(b.received_time) - parseTime(a.received_time));
}

/**
 * Our build's record. The live Kudu's 202 carries SCM-DEPLOYMENT-ID, and on 2026-12-02 08:09 it was
 * the id of the build's own record (3506127d-…), so when it comes that record is ours, and nothing
 * else is taken for it while Kudu has had less than recordGrace to list it. Without the id, or after
 * that, the newest build record since the send (pickOurDeployment). how says which.
 */
export function chooseOurs({ records, known, sentAt, trackingId, now }, timing = TIMING) {
  if (trackingId) {
    const byId = records.find((d) => d.id === trackingId && !isTemporary(d));
    if (byId) return { record: byId, how: "id" };
    if (now - sentAt < timing.recordGrace) return { record: null, how: "waiting for the id" };
  }
  return { record: pickOurDeployment(records, known, sentAt), how: "inferred" };
}

/**
 * A verdict as the heartbeat quotes it, minutes later perhaps: without the ages it was written with
 * ("; last log line 0 s ago", ", 43 s ago", " (3 min ago)"), which would read as current. The
 * quote carries the time it was reached instead.
 */
export function withoutAges(text) {
  return String(text ?? "")
    .replace(/;\s*last log line -?\d+ s ago/g, "")
    .replace(/\s*\(-?\d+ (s|min) ago\)/g, "")
    .replace(/,\s*-?\d+ (s|min) ago/g, "");
}

/** A value from Kudu or the app as it is printed: control characters shown as "?", and at most max characters. */
export function printable(text, max = 200) {
  const s = String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * One build record as a failure lists it: id, received, status, and when it ended or that it is
 * still open; named holds the ids Kudu's 202s named (SCM-DEPLOYMENT-ID).
 */
export function describeRecord(d, named = new Set()) {
  const word = STATUS_WORDS[d.status] ?? `status ${printable(d.status, 20)}`;
  const end = parseTime(d.end_time);
  const when = ended(d) ? (Number.isFinite(end) ? `ended at ${utc(end)}` : "ended, with no end time") : "still open";
  return `${printable(d.id, 80)}: received ${utc(parseTime(d.received_time))}, ${word}${d.status_text ? ` (${printable(d.status_text, 120)})` : ""}, ${when}${named.has(d.id) ? "; the record Kudu's 202 named" : ""}`;
}

/**
 * How far HEAD is from the commit the site runs, as the checks say it (#174). ahead: commits HEAD
 * has that the site's commit lacks; behind: the other way. known: whether this clone has that
 * commit at all.
 */
export function siteDistance({ running, known, ahead = 0, behind = 0 }) {
  if (!known) return `The commit the site runs (${running}) is not in this clone's history, so how far HEAD is from it is not known.`;
  const n = (k) => `${k} commit${k === 1 ? "" : "s"}`;
  if (!ahead && !behind) return `HEAD is the commit the site runs (${running}): this deploy sends it again.`;
  if (!behind) return `HEAD is ${n(ahead)} after what the site runs (${running}).`;
  if (!ahead) return `HEAD is ${n(behind)} before what the site runs (${running}): deploying it rolls the site back.`;
  return `HEAD and what the site runs (${running}) have parted: HEAD has ${n(ahead)} that commit lacks, and lacks ${n(behind)} of its.`;
}

/**
 * A change to the database that code from before it cannot run on. A commit has it when `file` names
 * `word`: docs/deploy.md, "Do not roll back past the birth year". When another such change comes, it
 * takes this one's place.
 */
export const NO_GOING_BACK_PAST = { file: "server/db.js", word: "keepBirthYears" };

/**
 * What to do when the site does not come up on the new commit. head and running: whether each commit has
 * NO_GOING_BACK_PAST, running being the one the site named before this deploy (false when it named none, or
 * one this clone does not have). Going back is offered only when it does not cross that change.
 */
export function siteDownAdvice({ head, running }) {
  const look = "Look at the app's log first (LogFiles/*_default_docker.log through Kudu, docs/hosting.md).";
  if (!head || running) return `${look} To go back, check out the previous commit and run this script again with --allow-other-commit.`;
  return (
    `${look} Do not go back to a commit without ${NO_GOING_BACK_PAST.word} in ${NO_GOING_BACK_PAST.file}: this deploy may have changed the ` +
    "database in a way older code cannot run on (docs/deploy.md). The commit the site ran before is one, or could not be checked. Fix the fault in a new commit and deploy that."
  );
}

/** Our build's record among Kudu's records: the newest build record since the send. */
export function pickOurDeployment(records, knownIds, sentAt) {
  return sinceSend(records, knownIds, sentAt)[0] ?? null;
}

/**
 * The rule above every other: what has been built or is building since our first send. A
 * deployment received after it that completed well is our build (succeeded); one still running
 * (running) means nothing is dead and nothing is sent again, whatever else says so.
 */
export function sinceOurSend({ records, known, sentAt, now }, timing = TIMING) {
  const ours = sinceSend(records, known, sentAt);
  return {
    succeeded: ours.find((d) => Number(d.status) === 4) ?? null,
    running: ours.find((d) => inProgress(d, now, timing)) ?? null,
  };
}

/**
 * Where our build stands. Only evidence makes a build dead (dead: true): Kudu says it failed;
 * its build record (never the temporary one) vanished; or Kudu never recorded a build for the
 * zip. Even then the caller first applies sinceOurSend: a build since the send that is running
 * or succeeded overrules it. While the record is open nothing is dead: a restart after Kudu took
 * the zip, or a log silent for `stalled`, is only reported ("suspect"), and a build still open
 * after `buildGiveUp` is "unknown", which ends the run without sending again.
 *   seen: whether our build record was in an earlier list.
 *   receiving: whether Kudu's temporary record of the zip is there.
 *   lastProgress: the newest time in the build's log, or NaN when the log cannot be read.
 *   configChangedAt: the app's lastModifiedTimeUtc as read now.
 *   events: activity-log entries.
 */
export function judgeBuild({ record, seen, receiving = false, sentAt, now, lastProgress = NaN, configChangedAt = NaN, events = [] }, timing = TIMING) {
  if (!record) {
    if (seen) return { state: "vanished", dead: true, text: "Kudu's record of the build has gone, as the record of the build cut off on 2026-12-01 did." };
    if (now - sentAt < timing.recordGrace) {
      return { state: "waiting", dead: false, text: receiving ? "Kudu is receiving the zip (its temporary record); waiting for the build's own record." : "Waiting for Kudu to record the deployment." };
    }
    return { state: "lost", dead: true, text: `Kudu has listed no build record for the zip ${Math.round((now - sentAt) / SECOND)} s after it was sent${receiving ? " (only its temporary record)" : ""}.` };
  }
  if (Number(record.status) === 4) return { state: "done", dead: false, text: `Built and copied at ${utc(parseTime(record.end_time))}.` };
  if (Number(record.status) === 3) {
    return { state: "failed", dead: true, text: `Kudu says the deployment failed${record.status_text ? ` (${record.status_text.replace(/\.+$/, "")})` : ""}.` };
  }
  const received = Number.isFinite(parseTime(record.received_time)) ? parseTime(record.received_time) : sentAt;
  // A restart counts once a minute has passed without the log moving on after it: a build that
  // goes on logging survived it, or it was not one.
  const restarts = [
    ...(configChangedAt > received ? [{ what: "The app's configuration changed", at: configChangedAt }] : []),
    ...restartEvents(events, received).map((e) => ({ what: `${e.operation.replace("Microsoft.Web/", "")} (activity log)`, at: e.at })),
  ].sort((a, b) => a.at - b.at);
  if (now - received > timing.buildGiveUp) {
    return { state: "unknown", dead: false, text: `Kudu's record of the build is still open ${Math.round((now - received) / MINUTE)} minutes after it took the zip. It is not sent again.` };
  }
  const open = "Kudu's record of it is still open, so it is not called dead; waiting for it to end.";
  for (const r of restarts) {
    const movedOn = Number.isFinite(lastProgress) && lastProgress > r.at + 15 * SECOND;
    if (!movedOn && now - r.at >= MINUTE) {
      return { state: "suspect", dead: false, text: `${r.what} at ${utc(r.at)}, after Kudu took the zip at ${utc(received)}, and the build's log has not moved since: that may have cut the build off. ${open}` };
    }
  }
  const progress = Math.max(received, Number.isFinite(lastProgress) ? lastProgress : -Infinity);
  if (Number.isFinite(lastProgress) && now - progress > timing.stalled) {
    return { state: "suspect", dead: false, text: `The build's log has had no new line for ${Math.max(0, Math.round((now - progress) / SECOND))} s (the last at ${utc(progress)}). ${open}` };
  }
  const word = STATUS_WORDS[record.status] ?? `status ${record.status}`;
  // Kudu stamps the log with its own clock, which can run a second or two ahead of this one
  // ("last log line -2 s ago" on 2026-12-02): an age is never below zero.
  const last = Number.isFinite(lastProgress) ? `; last log line ${Math.max(0, Math.round((now - progress) / SECOND))} s ago` : "";
  return { state: "building", dead: false, text: `${word}${record.status_text ? `: ${record.status_text}` : ""}${last}` };
}

/**
 * Where our first build stands when sending again is considered: finished (it, or any build
 * since the send, built: that is our build), open (its record, or any build record since the
 * send, is still open, whatever its log does: no second zip is sent over it), ended (it failed),
 * or gone (vanished, or never recorded). A zip Kudu recorded late is found by the ids known
 * before sending and the time it was sent. Temporary records count for nothing here.
 */
export function firstBuild({ records, first, known, sentAt, now = Infinity }, timing = TIMING) {
  const since = sinceOurSend({ records, known: known ?? new Set(), sentAt, now }, timing);
  if (since.succeeded) return { state: "finished", record: since.succeeded };
  const ours = (first && records.find((d) => d.id === first.id)) || pickOurDeployment(records, known ?? new Set(), sentAt);
  if (ours && !ended(ours)) return { state: "open", record: ours };
  if (since.running) return { state: "open", record: since.running };
  if (!ours) return { state: "gone", record: null };
  return { state: Number(ours.status) === 4 ? "finished" : "ended", record: ours };
}

/**
 * The time the site look measures an app's start against: the last zip Kudu may have taken (a
 * refused or 409'd one is no send), or the end of a build known to have finished if later, since an
 * app started before that may be an older build's process. sends are { sentAt, taken }.
 */
export function lookSince({ sends, builtAt = NaN }) {
  const lastSend = sends.filter((s) => s.taken).at(-1)?.sentAt ?? NaN;
  return builtAt > lastSend
    ? { sentAt: builtAt, since: "the build ended" }
    : { sentAt: lastSend, since: "the last zip was sent" };
}

/** Before sending the zip again: any build still running, ours included, is in the way. */
export function resendProblems({ records, now }, timing = TIMING) {
  return checkDeployments(records, now, timing).problems;
}

/**
 * Whether the site runs the new build. checks are { at, status, commit } from after the build
 * ended, oldest first: status of /, and the commit /api/version named (undefined when it did not
 * answer one). expected is the deployed commit's first 7 digits when that commit says its
 * commit (it has server/version.txt), else null; restartedAt is when the app was seen starting.
 * needRestart: the site may already have run the expected commit before this build (a redeploy
 * of what runs, or a first build that finished before ours), so the old process could name it.
 *   up: steady 200s from the new build: the expected commit, and when it cannot be told from
 *     the old one (needRestart, or no expected commit) a restart seen after the build and only
 *     answers after it.
 *   down / unverified: the deadline passed without that. Both end the run with exit 2.
 */
export function judgeSite({ checks, builtAt, restartedAt = NaN, expected = null, needRestart = false, now }, timing = TIMING) {
  const restarted = Number.isFinite(restartedAt) && restartedAt > builtAt;
  const afterRestart = (c) => restarted && c.at > restartedAt;
  const good = (c) => c.status === 200 && (!expected || c.commit === expected) && (expected && !needRestart ? true : afterRestart(c));
  let i = checks.length;
  while (i > 0 && good(checks[i - 1])) i--;
  const streak = checks.slice(i);
  const span = streak.length ? streak[streak.length - 1].at - streak[0].at : 0;
  if (streak.length >= timing.healthyStreak && span >= timing.healthySpan) {
    return {
      state: "up",
      text: !expected
        ? `The app restarted at ${utc(restartedAt)} and has answered 200 since. This commit cannot say which commit it is, so that is all that was checked.`
        : needRestart
          ? `The app restarted at ${utc(restartedAt)}, after the build, and since then answers 200 and says it runs ${expected}.`
          : `The site answers 200 and says it runs ${expected}.`,
    };
  }
  if (now - builtAt <= timing.siteDeadline) return { state: "wait", text: "" };
  const last = checks[checks.length - 1];
  const minutes = Math.round(timing.siteDeadline / MINUTE);
  if (!last || last.status !== 200) {
    return { state: "down", text: `The site has not answered 200 steadily in ${minutes} minutes since the build ended (last answer: ${last?.status ?? "none"}).` };
  }
  if (expected && needRestart && last.commit === expected) {
    return { state: "unverified", text: `The site says it runs ${expected}, but it ran ${expected} before this build too, and the restart this build causes was not seen in ${minutes} minutes, so the answers may be the old process's.` };
  }
  if (expected) {
    return { state: "unverified", text: `The site answers, but ${minutes} minutes after the build it says it runs ${last.commit ?? "an unknown commit"}, not ${expected}. The new build may not have started.` };
  }
  return { state: "unverified", text: `The site answers, but the app was not seen restarting in ${minutes} minutes, and this commit cannot say which commit it is, so the answers may be the old build's.` };
}

/**
 * The site as it is, judged before any FAILED is said. checks are { at, status, commit,
 * lastStart } (lastStart: when the app's container last started). Steady answers of 200 naming
 * the expected commit, from an app seen starting after sentAt (the last zip Kudu may have taken,
 * or the end of a build known to have finished, whichever is later), are a deploy
 * whatever Kudu's records said (#160): "up". Otherwise "not", with what was seen, so that the
 * failure says what was observed instead of guessing.
 */
export function judgeObserved({ checks, expected, sentAt, since = "the last zip was sent" }, timing = TIMING) {
  const good = (c) => Boolean(expected) && c.status === 200 && c.commit === expected && c.lastStart > sentAt;
  let i = checks.length;
  while (i > 0 && good(checks[i - 1])) i--;
  const streak = checks.slice(i);
  const span = streak.length ? streak[streak.length - 1].at - streak[0].at : 0;
  const last = checks[checks.length - 1];
  const started = last && Number.isFinite(last.lastStart)
    ? `the app last started at ${utc(last.lastStart)}, ${last.lastStart > sentAt ? "after" : "before"} ${since} (${utc(sentAt)})`
    : "when the app last started could not be read";
  const said = !last ? "nothing was seen"
    : `the site answers ${last.status ?? "nothing"} and ${last.commit === undefined ? "does not say which commit it runs" : `says it runs ${last.commit ?? "an unknown commit"}`}; ${started}`;
  if (streak.length >= timing.healthyStreak && span >= timing.healthySpan) {
    return { state: "up", text: `Kudu's records did not show it, but ${said}: the new commit runs.` };
  }
  return { state: "not", down: !last || last.status !== 200, text: `Seen just now: ${said}.${expected ? "" : " This commit cannot say which commit it is."}` };
}

// What Azure leaves in /home/site/wwwroot beside the repo's files: the build's output, and the
// placeholder page it made with the app. node_modules is a link to the container's own
// /node_modules and _del_node_modules is where the start script moves an old one; the listing
// skips both folders, and nothing under them is ever deleted.
export const BUILD_OUTPUT = new Set(["node_modules.tar.zst", "node_modules.tar.gz", "oryx-manifest.toml", ".ostype", "hostingstart.html"]);
export const SKIPPED_FOLDERS = new Set(["node_modules", "_del_node_modules"]);

/**
 * Sorts the files on the host (paths under site/wwwroot) into:
 *   prune: a path git history deleted, that the deployed tree does not have in any letter case,
 *     and that is not Azure's (#72). The host's file system ignores case, so `public/Logo.png`
 *     there is `public/logo.png`; deleting it would delete the live file.
 *   caseOnly: differs from a deployed file only in letter case. Never deleted.
 *   azure: what Azure made. Never deleted.
 *   unknown: never in git. Reported, never deleted.
 * deletedFiles must come from `git log --no-renames --diff-filter=D`, so a renamed file's old
 * path counts as deleted.
 */
export function classifyHostFiles({ hostFiles, deployedFiles, deletedFiles }) {
  const lower = (s) => s.toLowerCase();
  const deployed = new Set(deployedFiles);
  const deployedLower = new Set(deployedFiles.map(lower));
  const deletedLower = new Set(deletedFiles.map(lower));
  const out = { prune: [], caseOnly: [], azure: [], unknown: [] };
  for (const f of [...hostFiles].sort()) {
    if (deployed.has(f)) continue;
    const parts = f.split("/");
    if (deployedLower.has(lower(f))) out.caseOnly.push(f);
    else if (SKIPPED_FOLDERS.has(lower(parts[0])) || (parts.length === 1 && BUILD_OUTPUT.has(lower(f)))) out.azure.push(f);
    else if (parts.some((p) => !p || p === "." || p === "..")) out.unknown.push(f);
    else if (deletedLower.has(lower(f))) out.prune.push(f);
    else out.unknown.push(f);
  }
  return out;
}

const COPY = /^calories-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-before-[0-9a-f]{7,40}\.db$/;

/** calories-2026-12-01T16-52-21Z-before-cda34da.db: the local copy taken before deploying a commit. */
export function copyName(now, sha) {
  return `calories-${new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z").replaceAll(":", "-")}-before-${sha.slice(0, 7)}.db`;
}

/**
 * Which files in the copies folder go: copies beyond the newest `keep`, and every unfinished
 * copy (.partial) a run left behind. Other files are never touched.
 */
export function copiesToDelete(names, keep) {
  const partials = names.filter((n) => n.endsWith(".partial") && COPY.test(n.slice(0, -".partial".length)));
  return [...names.filter((n) => COPY.test(n)).sort().reverse().slice(keep), ...partials];
}

/**
 * Whether the database file stood still while it was copied. The copy is of the bytes, taken
 * without SQLite's locks, so a write that lands meanwhile can leave it torn, and integrity_check
 * caught only 18 of 164 torn copies in a trial (#129); this is the guard that matters. before and
 * after are Kudu's listings of /home/data.
 */
export function copyWasQuiet(before, after, name = "calories.db") {
  const find = (list, n) => list.find((e) => e.name === n);
  const a = find(before, name);
  const b = find(after, name);
  if (!a || !b) return { ok: false, text: `${name} is not in /home/data.` };
  if (find(before, `${name}-journal`) || find(after, `${name}-journal`)) {
    return { ok: false, text: "a write was under way (a -journal file was there)." };
  }
  if (a.size !== b.size || a.mtime !== b.mtime) return { ok: false, text: "the database was written to while it was being copied." };
  return { ok: true, text: "" };
}

/**
 * Whether `icacls <path>` shows the path open to one account only: every entry that account's.
 * account is DOMAIN\user. A folder's entries must be its own (nothing inherited from above it);
 * a file in that folder may inherit (inherited: true), since all it can inherit is that account.
 */
export function aclIsPrivate(icaclsOutput, target, account, { inherited = false } = {}) {
  const block = String(icaclsOutput).split(/\r?\n\s*\r?\n/)[0];
  const entries = block.split(/\r?\n/).map((l, i) => (i === 0 && l.toLowerCase().startsWith(target.toLowerCase()) ? l.slice(target.length) : l).trim()).filter(Boolean);
  if (!entries.length) return false;
  return entries.every((e) => {
    const at = e.lastIndexOf(":(");
    return at > 0 && e.slice(0, at).toLowerCase() === account.toLowerCase() && (inherited || !e.slice(at).includes("(I)"));
  });
}

/** Whether a lock is stale: its process is gone, or it is older than any run can be. */
export function lockIsStale({ held, alive, now }, timing = TIMING) {
  if (!held || !Number.isInteger(held.pid) || !Number.isFinite(Date.parse(held.since))) return true;
  return !alive || now - Date.parse(held.since) > timing.lockStale;
}

/** Blanks out each secret wherever it appears, so that no error message can show one. */
export function redact(text, secrets) {
  let out = String(text ?? "");
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join("[redacted]");
  return out;
}

export const USAGE = `Deploys the commit at HEAD to the live site, https://snapandlog.com.

  node scripts/deploy.mjs [flags]

  --dry-run                 Make every check and say what would be done; copy nothing, send nothing.
  --allow-dirty             Deploy although tracked files have uncommitted changes (they are not deployed).
  --allow-other-commit      Deploy although HEAD is not origin/main (to roll back, for one; read "Do not roll back" in docs/deploy.md first).
  --site-down-ok            Deploy although the site is not answering 200 and the app keeps restarting
                            (when the deploy is the fix).
  --unknown-config-time-ok  Deploy although Azure does not say when the app's configuration last changed.
  --byte-copy               Copy the database file's bytes through Kudu, as before #129, instead of
                            asking the running app for a backup (for an app from before #129, or one down).
  --skip-backup             Do not copy the live database first. Only when no copy can be had.
  --keep N                  How many database copies to keep (default 3).
  --no-prune                List files the repo deleted that are still on the host, but do not delete them.
  --help                    Show this.

Exit codes: 0 deployed and running the commit; 1 refused, nothing sent; 2 a zip was sent and the
site is not known to run it, so look at once; 130 stopped with Ctrl-C.`;

/** Reads the command line. Throws on anything it does not know. */
export function parseArgs(argv) {
  const flags = {
    dryRun: false, allowDirty: false, allowOtherCommit: false, siteDownOk: false, unknownConfigTimeOk: false,
    skipBackup: false, byteCopy: false, keep: 3, prune: true, help: false,
  };
  const names = {
    "--dry-run": "dryRun", "--allow-dirty": "allowDirty", "--allow-other-commit": "allowOtherCommit",
    "--site-down-ok": "siteDownOk", "--unknown-config-time-ok": "unknownConfigTimeOk", "--skip-backup": "skipBackup",
    "--byte-copy": "byteCopy", "--help": "help", "-h": "help",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (names[a]) flags[names[a]] = true;
    else if (a === "--no-prune") flags.prune = false;
    else if (a === "--keep") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error("--keep takes a whole number from 1 to 50.");
      flags.keep = n;
    } else throw new Error(`Unknown argument: ${a}\n\n${USAGE}`);
  }
  return flags;
}
