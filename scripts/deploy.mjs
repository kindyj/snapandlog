// Deploys the commit at HEAD to the live site (web app "snapandlog", resource group
// "calorie-tracker") and checks that the new commit is what runs. Run it on this machine, from any
// folder of the repo, with the Azure CLI signed in (az login):
//
//     node scripts/deploy.mjs              (--dry-run copies and sends nothing; --help lists flags)
//
// What it does, in order (docs/deploy.md says what each guard is known to catch):
//   1. Refuses, having changed nothing, when a tracked file has uncommitted changes, HEAD is not
//      origin/main, the app is not running, its configuration changed or it started in the last
//      5 minutes, the activity log shows a restart of it or its plan in that time, another
//      deployment is running or finished in the last 2 minutes, the site is not answering 200,
//      this machine's clock is off, or another run on this machine holds the lock. When Kudu
//      gives no answer or a 5xx before anything is sent, it says "Kudu is not answering", with
//      the status, how long it took and what the site answers, and refuses (#245).
//   2. Asks the running app for a backup (a request file through Kudu, #129): the app makes a
//      consistent copy through SQLite, checks it and stores it in the backups container. The
//      script confirms it there, downloads it into a folder of this Windows account's own, outside
//      every repo (%LOCALAPPDATA%\snapandlog\deploy-backups), open to this account alone, checks
//      it, and keeps the newest three (#53). The copies hold every password hash. --byte-copy
//      copies the file's bytes through Kudu instead, as before.
//   3. Waits until the activity log can show anything that happened before step 1, looks once
//      more, and sends `git archive` of the commit to Kudu, which builds it as before.
//   4. Watches the build by its own record, never Kudu's temporary one (#160). On evidence that
//      it died (Kudu says it failed, its record vanished, or Kudu never recorded a build), it
//      sends it once more, but never while any build since the first send is running or has
//      succeeded, nothing else is building, and the site does not already run it (#75);
//      otherwise it stops with exit 2 for a person to look. An open record is never dead.
//   5. Watches https://snapandlog.com until it answers 200 steadily and /api/version names the
//      new commit; when the site named that commit before this build too, or the commit cannot
//      name itself, only answers after the app is seen restarting count.
//   6. Deletes from the host the files git history deleted that the deployed tree does not have
//      in any letter case (#72), and lists any other file there without touching it.
//
// Exit codes: 0 deployed and running the commit, or a dry run that found nothing in the way; 1
// refused, nothing sent; 2 a zip was sent and the site is not known to run it: look at once; 130
// stopped with Ctrl-C.
//
// It never prints a token, and never reads the app's settings. On Windows az is run as its own
// python.exe, for the reason scripts/set-fdc-key.ps1 gives. Everything it touches comes through
// `io`, so that test/deploy-flow.test.js can run it against a fake Azure.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BYTE_COPY_ADVICE, KUDU_READ_MS, NO_GOING_BACK_PAST, TIMING, USAGE, aclIsPrivate, checkBackupPath, checkClock, checkDeployments, checkGit, checkQuiet, checkSite,
  classifyHostFiles, copiesToDelete, copyName, copyWasQuiet, firstBuild, judgeBuild, judgeSite, lockIsStale, parseArgs, parseTime,
  chooseOurs, describeRecord, isTemporary, judgeObserved, kuduNotAnswering, lookSince, printable, readBackupAnswer, readBlobList, redact, requestId,
  fetchErrorText, isLocalFetchFault, resendProblems, sendVerdict, siteDistance, siteDownAdvice, sinceOurSend, sinceSend, thisMachineFault, utc, withoutAges,
} from "./deploy-rules.mjs";

export const ENDPOINTS = {
  scm: "https://snapandlog.scm.azurewebsites.net",
  // The app's own azurewebsites.net address answers 403 to all but Cloudflare (docs/hosting.md).
  site: "https://snapandlog.com",
  arm: "https://management.azure.com",
  // The container the app's backups go to (BACKUP_CONTAINER_URL; not a secret). This account
  // holds Storage Blob Data Reader there, which reads and lists and writes nothing (#143).
  backups: "https://snapandlogbackups.blob.core.windows.net/backups",
};
const GROUP = "calorie-tracker";
const APP = "snapandlog";
const PLAN_GROUP = "Database";
const PLAN = "asp-certdrill";
// The audience az itself asks for when it talks to Kudu (app_service_resource_id in the az 2.83
// source); Azure Resource Manager gets its own.
const KUDU_AUDIENCE = "https://appservice.azure.com";
const ARM_AUDIENCE = "https://management.azure.com";
const STORAGE_AUDIENCE = "https://storage.azure.com/";
// Blob Storage takes a bearer token only with a version header (2017-11-09 or later); this is
// the version server/backup.js uploads with.
const STORAGE_VERSION = "2023-11-03";
const POLL_MS = 10_000;

export class Refused extends Error {}

/**
 * Kudu gave no answer, or a 5xx (#245). Its message is what the error said before, so every line
 * that prints one reads as it did; before anything is sent, the run says "Kudu is not answering"
 * from the rest (kuduNotAnswering in deploy-rules.mjs), not a stack trace.
 */
class KuduNotAnswering extends Error {
  constructor(message, { url, status = null, ms, cause, local = false }) {
    super(message, cause ? { cause } : undefined);
    // local: the fetch, or the answer's body, failed because of this machine (isLocalFetchFault),
    // so the run says that, not that Kudu is not answering.
    Object.assign(this, { url, status, ms, local });
  }
}

/**
 * An answer whose body cannot be used and is not Kudu failing to answer: a body from Resource
 * Manager or the backups' storage that did not come, or one from Kudu or Resource Manager that was
 * to be JSON and is not. Its message is the error's own, so every line that prints one reads as it
 * did; before anything is sent, the run says what happened instead of a stack trace.
 */
class UnreadableBody extends Error {
  constructor(cause, { url, notJson }) {
    super(cause.message, { cause });
    Object.assign(this, { url, notJson });
  }
}

/**
 * A request to Resource Manager or the backups' storage that got no answer at all. Its message is
 * the error's own, so every line that prints one reads as it did; before anything is sent, the run
 * says which address gave none instead of a stack trace.
 */
class NoAnswer extends Error {
  constructor(cause, { url, ms }) {
    super(cause.message, { cause });
    Object.assign(this, { url, ms });
  }
}

// --- The real world --------------------------------------------------------------------------

function runGit(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Refused(`git ${args[0]} failed: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

function azRunner() {
  if (process.platform !== "win32") return { cmd: "az", pre: [] };
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir || !fs.existsSync(path.join(dir, "az.cmd"))) continue;
    const python = path.join(dir, "..", "python.exe");
    if (fs.existsSync(python)) return { cmd: python, pre: ["-IBm", "azure.cli"] };
  }
  throw new Refused("The Azure CLI (az) is not installed or not on PATH.");
}

function runAz(args) {
  const { cmd, pre } = azRunner();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...pre, ...args], { windowsHide: true, env: { ...process.env, AZ_INSTALLER: "MSI" } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(new Refused(`az could not be run: ${e.message}`)));
    child.on("close", (code) => {
      // An error's text never includes what az printed to stdout, which is where a token goes.
      if (code === 0) resolve(out.trim().split(/\r?\n/).pop());
      else reject(new Refused(`az ${args.slice(0, 2).join(" ")} failed: ${redact(err.trim(), [out.trim()])}`));
    });
  });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // it exists, and belongs to someone else
  }
}

/**
 * Makes `dir` open to this account only, then reads back the folder and every file in it, and
 * says whether that could be confirmed. On Windows a folder would otherwise inherit what is above
 * it (the folder this was written on, at the root of a second drive, hands down "Authenticated
 * Users: Modify"), and a file can carry entries of its own; on other systems the folder is 700
 * and each file 600.
 */
export function secureFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).isFile());
  if (process.platform !== "win32") {
    fs.chmodSync(dir, 0o700);
    for (const f of files) fs.chmodSync(f, 0o600);
    const loose = [dir, ...files].find((p) => fs.statSync(p).mode & 0o077);
    return loose ? { ok: false, text: `${loose} is open to others (mode ${(fs.statSync(loose).mode & 0o777).toString(8)})` } : { ok: true, text: "" };
  }
  const account = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const set = spawnSync("icacls", [dir, "/inheritance:r", "/grant:r", `${account}:(OI)(CI)F`], { encoding: "utf8", windowsHide: true });
  if (set.status !== 0) return { ok: false, text: `icacls failed: ${(set.stderr || set.stdout || "").trim()}` };
  for (const [target, inherited] of [[dir, false], ...files.map((f) => [f, true])]) {
    const show = spawnSync("icacls", [target], { encoding: "utf8", windowsHide: true });
    if (show.status !== 0) return { ok: false, text: `icacls failed on ${target}` };
    if (!aclIsPrivate(show.stdout, target, account, { inherited })) return { ok: false, text: `icacls shows other entries on ${target}:\n${show.stdout.trim()}` };
  }
  return { ok: true, text: "" };
}

/** This account's own folder for the copies, outside every repo, so that no copy or zip of a project carries them. */
export function defaultCopiesDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (platform === "win32") return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local"), "snapandlog", "deploy-backups");
  return path.posix.join(env.XDG_STATE_HOME || path.posix.join(home, ".local", "state"), "snapandlog", "deploy-backups");
}

export function realIo() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  return {
    root, endpoints: ENDPOINTS, timing: TIMING, pollMs: POLL_MS, copiesDir: defaultCopiesDir(),
    say: (line) => console.log(line),
    now: () => Date.now(),
    randomHex: () => randomBytes(4).toString("hex"),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // Calls fn every ms until the function it answers is called; it never keeps the process alive.
    every: (ms, fn) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
    fetch: (url, init) => fetch(url, init),
    git: (args) => runGit(root, args),
    az: runAz,
    pid: process.pid,
    pidAlive,
    secureFolder,
    exit: (code) => process.exit(code),
    onStop: (handler) => {
      process.once("SIGINT", handler);
      return () => process.off("SIGINT", handler);
    },
  };
}

// --- The run -------------------------------------------------------------------------------------

/** Runs a deploy with the given arguments and world, and answers the exit code. */
export async function deploy(argv, io) {
  const T = io.timing;
  const { scm, site, arm, backups } = io.endpoints;
  const secrets = [];
  let lastSaidAt = io.now(); // while a heartbeat runs (step 2's copy, and from "4. Deploying" on), a line at least this often (T.heartbeat)
  const say = (line = "") => {
    lastSaidAt = io.now();
    io.say(redact(line, secrets));
  };
  // What the heartbeat reports (#174). It runs on a timer, not in the watch loops, because one
  // pass of a loop can wait minutes on slow answers (136 s of silence on the reviewer's fake with
  // every answer taking 25 s), and it says how Kudu is answering rather than repeat a stale verdict.
  const news = { text: "", at: NaN }; // the latest a watch loop learned, and when
  // Requests to Kudu, Resource Manager or the backups' storage not yet answered: { url, at }. They
  // are printed by where(), host and path only: never a query, so never a token or a SAS (the
  // script uses none: a token goes in a header, and redact() blanks any that reaches a line).
  const asking = new Set();
  const kudu = { okAt: NaN, troubleSince: NaN, trouble: "" }; // Kudu's last good answer; when it began failing, and how
  const heard = (text) => {
    news.text = text;
    news.at = io.now();
  };
  function heartbeat() {
    const now = io.now();
    if (now - lastSaidAt < T.heartbeat) return;
    const parts = [];
    if (Number.isFinite(kudu.troubleSince)) {
      parts.push(`${kudu.local ? "This machine has not reached Kudu" : "Kudu has not answered properly"} since ${utc(kudu.troubleSince)} (${kudu.trouble})${Number.isFinite(kudu.okAt) ? `; its last good answer was at ${utc(kudu.okAt)}` : ""}.`);
    }
    const oldest = [...asking].sort((a, b) => a.at - b.at)[0];
    if (oldest && now - oldest.at >= 15_000) parts.push(`Waiting ${Math.round((now - oldest.at) / 1000)} s for ${where(oldest.url)} to answer.`);
    // Dated, and without its "N s ago": a minute-old "last log line 0 s ago" would read as current.
    if (news.text) parts.push(`The latest, at ${utc(news.at)}: ${withoutAges(news.text)}`);
    const elapsed = sends.length ? `${Math.round((now - sends[0].sentAt) / 1000)} s` : utc(now);
    say(`  ${elapsed}: still ${beating}. ${parts.join(" ")}`.trimEnd());
  }
  let beating = "watching";
  let stopHeartbeat = () => {};
  /** Starts the heartbeat for a stage ("watching", "waiting for the backup"), ending any before it. */
  function startHeartbeat(what) {
    stopHeartbeat();
    beating = what;
    lastSaidAt = io.now();
    stopHeartbeat = io.every(5000, heartbeat);
  }
  function endHeartbeat() {
    stopHeartbeat();
    stopHeartbeat = () => {};
  }
  const lines = (text) => text.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const git = (args) => io.git(args);
  let sent = false; // once true, any failure means the site may be affected
  let release = () => {};
  let partial = null;
  let work = null;
  const cleanUp = () => {
    release();
    if (partial) fs.rmSync(partial, { force: true });
    if (work) fs.rmSync(work, { recursive: true, force: true });
  };
  // The backup request file step 2 wrote and the app has not answered yet: { url, taken }. Ctrl-C
  // takes it away (#177), so the app does not make a backup nobody waits for.
  let request = null;
  let stopping = null; // the stop's cleanup, once a Ctrl-C has begun it (#180)
  // Ends the download in progress when a stop begins (#186): the stop deletes the .partial copy, and
  // the download would otherwise go on writing into it (on Windows the delete works while it is open).
  let downloading = null;
  let downloadEnded = null; // settles once that download's streams are closed, or have failed to (#197)
  /** The local copy work (a download's end, the rename, the pruning of older copies) never goes on after a stop (#186). */
  function mayChangeCopies() {
    if (stopping) throw new Refused("Stopped: the local copies were left as they were.");
  }
  let stopBegun;
  const stopHasBegun = new Promise((r) => (stopBegun = r)); // answers the stop's cleanup, once it has begun
  /** Best effort, and bounded: says what became of the request file. Never throws, never hangs. */
  async function withdrawRequest() {
    const req = request; // the main flow may set `request` to null while this waits (#180)
    if (!req) return "";
    if (req.taken) return "\nThe app had already taken the backup request, so it may make one extra backup. That is harmless.";
    let timer;
    try {
      const res = await Promise.race([
        call(req.url, { method: "DELETE", headers: { "if-match": "*" }, timeoutMs: 10_000, duringStop: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in 15 s")), 15_000); timer.unref?.(); }),
      ]);
      await res.body?.cancel();
      if (res.ok) return "\nThe backup request was removed from the app's folder, so no backup will be made for it.";
      if (res.status === 404 && !req.landed) return "\nThe stop came while the backup request was still being written, and Kudu has no file by that name, so it may never have reached the app's folder. If Kudu finishes the write anyway, the app may make one extra backup. That is harmless.";
      if (res.status === 404) return "\nThe backup request was already gone (the app may have just taken it), so it may make one extra backup. That is harmless.";
      return `\nThe backup request could not be removed (Kudu answered ${res.status}), so the app may make one extra backup. That is harmless.`;
    } catch (e) {
      return `\nThe backup request could not be removed (${printable(e.message)}), so the app may make one extra backup. That is harmless.`;
    } finally {
      clearTimeout(timer);
    }
  }
  const stopWatching = io.onStop?.(() => { const first = !stopping; stopping ??= (async () => {
    const wasDownloading = downloading !== null;
    const unfinished = partial;
    downloading?.abort();
    cleanUp();
    say(request && !request.taken ? "\nStopping: removing the backup request..." : "\nStopping..."); // at once, before any wait
    // A write stream opens its file after it is built, and one destroyed before that still opens it
    // and closes it, after the delete above (#197: shown with a stream on its own, not in the flow).
    // So a stop that ended a download waits, bounded, for its streams to close, and deletes again.
    // The timer is not unref'd on purpose: if the download never settled and nothing else kept the
    // process alive, node would exit 0 without ever saying Stopped. It is cleared as soon as the
    // wait ends, so it holds the process for 3 seconds at most.
    if (wasDownloading && unfinished) {
      let timer;
      await Promise.race([downloadEnded, new Promise((r) => { timer = setTimeout(r, 3000); })]);
      clearTimeout(timer);
      fs.rmSync(unfinished, { force: true });
    }
    const removed = await withdrawRequest();
    say(sent
      ? "\nStopped (exit 130). The zip was already sent, and Azure goes on building it. Check https://snapandlog.com and the deployments list before doing anything else."
      : `\nStopped (exit 130). Nothing was sent.${removed}`);
    io.exit(130);
  })();
    if (first) stopBegun();
    return stopping;
  });

  // --- Tokens and requests ---
  const tokens = {};
  async function token(audience, fresh = false) {
    if (!tokens[audience] || fresh) {
      tokens[audience] = await io.az(["account", "get-access-token", "--resource", audience, "--query", "accessToken", "-o", "tsv"]);
      secrets.push(tokens[audience]);
    }
    return tokens[audience];
  }
  let subscription = null;

  /**
   * The token audience for an address: Kudu's for Kudu's own host, Resource Manager's for its
   * own, Storage's for the backups' storage account, and none for anything else, compared as
   * parsed origins (a host that merely begins with Kudu's name gets nothing).
   */
  function audienceFor(url) {
    let origin;
    try {
      origin = new URL(url).origin;
    } catch {
      return null;
    }
    if (origin === new URL(scm).origin) return KUDU_AUDIENCE;
    if (origin === new URL(arm).origin) return ARM_AUDIENCE;
    if (origin === new URL(backups).origin) return STORAGE_AUDIENCE;
    return null;
  }
  /**
   * An address as this script prints it: the host and, for Resource Manager, only the last part
   * of the path (the resource's name). A Resource Manager address carries the subscription id,
   * which does not belong in output that gets pasted into issues (#160).
   */
  function where(url) {
    try {
      const u = new URL(url);
      if (u.origin === new URL(arm).origin) return `${u.host}/…/${u.pathname.split("/").filter(Boolean).pop() ?? ""}`;
      return `${u.host}${u.pathname}`;
    } catch {
      return "an address that cannot be read";
    }
  }
  /** A request with the right token, to Kudu or to Azure Resource Manager. Gets a new token once on a 401. */
  async function call(url, { method = "GET", headers = {}, body, timeoutMs = KUDU_READ_MS, duringStop = false, beforeFetch } = {}) {
    // The one choke point for everything that changes the host (#180): every POST, PUT and DELETE
    // goes through here, and once a Ctrl-C has begun none may start, but the stop's own DELETE of
    // the backup request (duringStop). The main flow's call never returns (a throw would be caught
    // and retried by the flow's own handlers); the stop ends the run as 130.
    const frozen = () => stopping && !duringStop && method !== "GET" && method !== "HEAD";
    if (frozen()) await new Promise(() => {});
    const audience = audienceFor(url);
    if (!audience) throw new Error(`Refusing to send a token to ${where(url)}: it is neither Kudu, Azure Resource Manager nor the backups' storage.`);
    const version = audience === STORAGE_AUDIENCE ? { "x-ms-version": STORAGE_VERSION } : {};
    for (let attempt = 0; ; attempt++) {
      const auth = `Bearer ${await token(audience, attempt > 0)}`;
      if (frozen()) await new Promise(() => {}); // a stop may have begun while the token was fetched
      beforeFetch?.();
      const asked = { url, at: io.now() };
      asking.add(asked);
      let res;
      try {
        res = await io.fetch(url, { method, body, signal: AbortSignal.timeout(timeoutMs), headers: { authorization: auth, "cache-control": "no-cache", ...version, ...headers } });
      } catch (e) {
        if (audience === KUDU_AUDIENCE) throw noAnswerFromKudu(e, url, asked.at);
        throw new NoAnswer(e, { url, ms: io.now() - asked.at });
      } finally {
        asking.delete(asked);
      }
      if (audience === KUDU_AUDIENCE) {
        if (res.status >= 500) kuduFailed(`it answered ${res.status}`);
        else {
          kudu.okAt = io.now();
          kudu.troubleSince = NaN;
        }
      }
      if (res.status !== 401 || attempt > 0) return res;
      // The zip's POST is not repeated over a 401 whose body failed: send() takes that failure and
      // the deployments list decides.
      await (method === "POST" ? res.body?.cancel() : discard(res));
    }
  }
  function kuduFailed(how, local = false) {
    if (!Number.isFinite(kudu.troubleSince)) kudu.troubleSince = io.now();
    kudu.trouble = how;
    kudu.local = local;
  }
  /** A request to Kudu, or a body from it, that failed: no answer, or this machine's own fault. */
  function noAnswerFromKudu(e, url, askedAt) {
    const local = isLocalFetchFault(e);
    kuduFailed(local ? fetchErrorText(e) : `no answer: ${fetchErrorText(e)}`, local);
    return new KuduNotAnswering(fetchErrorText(e), { url, ms: io.now() - askedAt, cause: e, local });
  }
  /**
   * read() takes the body of an answer to url. A body that does not come within the request's time
   * limit (which covers the body too), or whose connection drops, is from Kudu no answer, and from
   * anywhere else an UnreadableBody, as is one that read() finds is not JSON.
   */
  async function readBody(url, askedAt, read) {
    try {
      return await read();
    } catch (e) {
      // "terminated" is what fetch says when the connection drops under a body.
      const cutOff = e.name === "TimeoutError" || e.message === "terminated";
      if (cutOff && audienceFor(url) === KUDU_AUDIENCE) throw noAnswerFromKudu(e, url, askedAt);
      if (cutOff || e instanceof SyntaxError) throw new UnreadableBody(e, { url, notJson: !cutOff });
      throw e;
    }
  }
  /**
   * Drops the body of an answer whose status is all the run needs. cancel() fails when the
   * connection has already gone, and the status says the same either way.
   */
  const discard = (res) => res.body?.cancel().catch(() => {});
  /** What an error status from url ends a run with: a 5xx from Kudu is Kudu not answering. */
  function errorStatus(url, status, askedAt) {
    const text = `${where(url)} answered ${status}`;
    if (status >= 500 && audienceFor(url) === KUDU_AUDIENCE) return new KuduNotAnswering(text, { url, status, ms: io.now() - askedAt });
    return new Refused(text);
  }
  async function json(url) {
    const askedAt = io.now();
    const res = await call(url);
    if (!res.ok) {
      await discard(res);
      throw errorStatus(url, res.status, askedAt);
    }
    return readBody(url, askedAt, () => res.json());
  }

  // --- What the host says ---
  async function appState() {
    const url = `${arm}/subscriptions/${subscription}/resourceGroups/${GROUP}/providers/Microsoft.Web/sites/${APP}?api-version=2023-12-01`;
    const p = (await json(url)).properties ?? {};
    return { state: p.state, lastModified: p.lastModifiedTimeUtc }; // nothing else is read from it
  }
  /** Activity-log entries on the web app and on its plan since `since`. */
  async function activity(since, until) {
    const out = [];
    for (const [group, pattern] of [[GROUP, `/providers/microsoft.web/sites/${APP}`], [PLAN_GROUP, `/providers/microsoft.web/serverfarms/${PLAN}`]]) {
      const filter = `eventTimestamp ge '${new Date(since).toISOString()}' and eventTimestamp le '${new Date(until).toISOString()}' and resourceGroupName eq '${group}'`;
      let next = `${arm}/subscriptions/${subscription}/providers/Microsoft.Insights/eventtypes/management/values` +
        `?api-version=2015-04-01&$filter=${encodeURIComponent(filter)}&$select=eventTimestamp,operationName,status,resourceId`;
      while (next) {
        const page = await json(next);
        for (const e of page.value ?? []) {
          const id = String(e.resourceId ?? "").toLowerCase();
          if (!(id.endsWith(pattern) || id.includes(`${pattern}/`))) continue;
          out.push({ time: e.eventTimestamp, operation: e.operationName?.value, status: e.status?.value });
        }
        next = page.nextLink;
      }
    }
    return out;
  }
  const deployments = () => json(`${scm}/api/deployments`);
  const vfs = (p) => `${scm}/api/vfs/${p.split("/").map(encodeURIComponent).join("/")}`;
  /** This machine's clock less Azure's, from the Date header of a Kudu answer (to the second). */
  async function clockSkew() {
    const url = `${scm}/api/deployments`;
    const before = io.now();
    const res = await call(url);
    await readBody(url, before, () => res.body?.cancel()).catch((e) => {
      if (res.ok) throw e;
      throw errorStatus(url, res.status, before); // Kudu answered: its status is what is said
    });
    return (before + io.now()) / 2 - Date.parse(res.headers.get("date") ?? "");
  }
  /** Every file under site/wwwroot but the packages, as paths relative to it. */
  async function hostFiles() {
    const files = [];
    const walk = async (dir) => {
      for (const e of await json(vfs(`site/wwwroot/${dir}`))) {
        if (e.mime !== "inode/directory") files.push(dir + e.name);
        else if (!(dir === "" && ["node_modules", "_del_node_modules"].includes(e.name.toLowerCase()))) await walk(`${dir}${e.name}/`);
      }
    };
    await walk("");
    return files;
  }
  /** When the app's container last started: its start script makes the node_modules link again. */
  async function lastStart() {
    try {
      const e = (await json(vfs("site/wwwroot/"))).find((x) => x.name === "node_modules");
      return e ? parseTime(e.mtime) : NaN;
    } catch {
      return NaN;
    }
  }
  async function siteStatus() {
    try {
      const res = await io.fetch(`${site}/`, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "cache-control": "no-cache" } });
      await res.body?.cancel();
      return res.status;
    } catch {
      return null;
    }
  }
  /** The commit the site says it runs, null when it says it does not know, undefined when it does not say. */
  async function siteCommit() {
    try {
      const res = await io.fetch(`${site}/api/version`, { signal: AbortSignal.timeout(20_000), headers: { "cache-control": "no-cache" } });
      if (!res.ok) {
        await res.body?.cancel();
        return undefined;
      }
      const body = await res.json();
      return typeof body?.commit === "string" || body?.commit === null ? body.commit : undefined;
    } catch {
      return undefined;
    }
  }
  /** The newest time in a build's log, its details included, or NaN when it cannot be read. */
  async function buildProgress(id) {
    try {
      const entries = await json(`${scm}/api/deployments/${encodeURIComponent(id)}/log`);
      const times = entries.map((e) => parseTime(e.log_time));
      const last = [...entries].reverse().find((e) => e.details_url);
      if (last?.details_url && audienceFor(last.details_url) === KUDU_AUDIENCE) times.push(...(await json(last.details_url)).map((e) => parseTime(e.log_time)));
      const known = times.filter(Number.isFinite);
      return known.length ? Math.max(...known) : NaN;
    } catch {
      return NaN;
    }
  }

  // --- Paths, set at the start of run() ---
  // All worktrees share one git folder, so the lock and the record of the last deploy live
  // there. The database copies do not: they live in this account's own folder (io.copiesDir).
  let lockFile;
  let lastFile;
  let copiesDir;

  // --- The lock: one deploy at a time from this clone ---
  /**
   * The lock is a file made with the exclusive flag, so only one run can make it. A stale one
   * (its process gone, or older than any run) is replaced only by the run that first makes the
   * breaker file beside it, also with the exclusive flag: that run checks the lock is still the
   * stale one, deletes it, and makes its own, exclusively again. Any other run in that moment
   * finds the breaker or the new lock and stops.
   */
  function takeLock(head) {
    const mine = JSON.stringify({ pid: io.pid, since: new Date(io.now()).toISOString(), commit: head, folder: io.root });
    const breaker = `${lockFile}.breaking`;
    const readLock = (file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
    };
    const release = () => {
      if (readLock(lockFile) === mine) fs.rmSync(lockFile, { force: true });
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.writeFileSync(lockFile, mine, { flag: "wx" });
        return release;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      const text = readLock(lockFile);
      if (text === null) continue;
      let held = null;
      try {
        held = JSON.parse(text);
      } catch {}
      if (!lockIsStale({ held, alive: held && io.pidAlive(held.pid), now: io.now() }, T)) {
        throw new Refused(`Another deploy from this clone is running (process ${held.pid}, from ${held.folder}, since ${held.since}). If it is not, delete ${lockFile}.`);
      }
      try {
        fs.writeFileSync(breaker, String(io.pid), { flag: "wx" });
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        // A breaker left by a run that died while replacing a lock (that takes milliseconds).
        if (Date.now() - fs.statSync(breaker).mtimeMs > 60_000) { // the file system's clock, as the file's time is
          fs.rmSync(breaker, { force: true });
          continue;
        }
        throw new Refused("Another deploy is taking over the stale lock at this moment. Try again.");
      }
      try {
        if (readLock(lockFile) !== text) continue; // replaced meanwhile: look again
        fs.rmSync(lockFile, { force: true });
        try {
          fs.writeFileSync(lockFile, mine, { flag: "wx" });
          return release;
        } catch (e) {
          if (e.code !== "EEXIST") throw e;
        }
      } finally {
        fs.rmSync(breaker, { force: true });
      }
    }
    throw new Refused(`Could not take the lock ${lockFile}.`);
  }

  // --- The copy of the database (#53, #129) ---
  /** Makes the copies' folder private and deletes unfinished copies; refuses when it cannot. */
  function readyCopiesFolder() {
    mayChangeCopies();
    const secured = io.secureFolder(copiesDir);
    if (!secured.ok) throw new Refused(`Could not make ${copiesDir} open to this account alone (${secured.text}). The copies hold every password hash, so none was made.`);
    const gone = copiesToDelete(fs.readdirSync(copiesDir), Infinity).filter((n) => n.endsWith(".partial"));
    for (const n of gone) fs.rmSync(path.join(copiesDir, n), { force: true });
    if (gone.length) say(`  Deleted ${gone.length} unfinished cop${gone.length === 1 ? "y" : "ies"} a run left behind.`);
  }

  /** Writes a response into the .partial copy; a stop ends it (#186). */
  async function download(res) {
    mayChangeCopies();
    downloading = new AbortController();
    let ended;
    downloadEnded = new Promise((r) => (ended = r));
    try {
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(partial, { mode: 0o600 }), { signal: downloading.signal });
    } catch (e) {
      // A system call that failed is this machine's disk: the body's own failures carry none.
      if (!e.syscall) throw e;
      throw new Refused(`The copy of the database could not be written in ${copiesDir} (${e.code}). Check that disk, then run again.`);
    } finally {
      downloading = null;
      ended();
    }
    mayChangeCopies();
  }

  /** Opens a downloaded copy with SQLite: "ok" with its page count, or what is wrong with it. */
  async function checkLocalCopy(file) {
    const { DatabaseSync } = await import("node:sqlite"); // here, so only a real copy prints its warning
    try {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()) return { verdict: "it has no users table", pages: 0 };
        const rows = db.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]);
        if (rows.length !== 1 || rows[0] !== "ok") return { verdict: rows.slice(0, 5).join("; "), pages: 0 };
        return { verdict: "ok", pages: db.prepare("PRAGMA page_count").get().page_count };
      } finally {
        db.close();
      }
    } catch (e) {
      return { verdict: e.message, pages: 0 };
    }
  }

  /**
   * Keeps a checked copy: renames it into place, deletes copies beyond the newest `keep`, and
   * reads every copy back as this account's alone, deleting the new one when that fails.
   */
  function keepCopy(final, keep) {
    mayChangeCopies();
    fs.renameSync(partial, final);
    partial = null;
    const old = copiesToDelete(fs.readdirSync(copiesDir), keep);
    for (const n of old) fs.rmSync(path.join(copiesDir, n), { force: true });
    const again = io.secureFolder(copiesDir);
    if (!again.ok) {
      fs.rmSync(final, { force: true });
      throw new Refused(`The new copy could not be confirmed open to this account alone (${again.text}), so it was deleted. Nothing was sent.`);
    }
    say(`  ${final}`);
    return old.length;
  }

  /**
   * The database through the running app (#129): a request file through Kudu, which the app
   * answers with a backup made through SQLite (a consistent copy, checked, and stored in the
   * backups container; server/backup-requests.js). The script confirms the blob in the container
   * and downloads it to this account's folder, where SQLite checks it again.
   */
  async function backupThroughApp(head, keep) {
    readyCopiesFolder();
    const askedAt = io.now();
    const id = requestId(askedAt, io.randomHex());
    const folder = "data/backup-requests/";
    // Set before the PUT: a Ctrl-C while it is in flight must still take the file away (#180).
    request = { url: vfs(`${folder}${id}.request`), taken: false, landed: false };
    const put = await call(vfs(`${folder}${id}.request`), {
      method: "PUT", body: JSON.stringify({ commit: head.slice(0, 7), asked: utc(askedAt) }), headers: { "content-type": "application/json" },
    });
    await discard(put);
    if (!put.ok) {
      request = null; // Kudu refused it: there is no file to take away
      const text = `Kudu answered ${put.status} when asked to write the backup request.`;
      // A 5xx is Kudu not answering, and the copy of the file's bytes goes through Kudu too.
      if (put.status >= 500) throw new KuduNotAnswering(text, { url: vfs(`${folder}${id}.request`), status: put.status, ms: io.now() - askedAt });
      throw new Refused(`${text} ${BYTE_COPY_ADVICE}`);
    }
    request.landed = true;
    say(`  Asked the running app for a backup at ${utc(askedAt)} (${folder}${id}.request).`);
    heard("waiting for the app to take the backup request");
    let taken = false;
    let text = null;
    let toldAt = io.now();
    // Why the latest look failed: Kudu's listing could not be read, or Kudu answered 5xx to the read
    // of an answer it lists. Null otherwise (another error status to that read is kept in refusedRead
    // alone). A wait that ends with the latest look failing because Kudu gave no answer, or a 5xx,
    // says that (a copy of the file's bytes goes through Kudu too), not that the app did not answer.
    let lastLook = null;
    // The status Kudu gave the latest read of an answer it lists, null while no read was refused.
    let refusedRead = null;
    while (text === null) {
      await io.sleep(5000);
      const waited = io.now() - askedAt;
      let names = null;
      try {
        names = new Set((await json(vfs(folder))).map((e) => e.name));
        lastLook = null;
      } catch (e) {
        lastLook = e; // Kudu not answering: looked at again, within the limits below
      }
      if (names?.has(`${id}.json`)) {
        request = null; // the app has answered: nothing of the request is left to remove
        taken = true; // so from here the limit is the one on the app's answer
        const readAt = io.now();
        const url = vfs(`${folder}${id}.json`);
        const res = await call(url);
        if (res.ok) {
          text = await readBody(url, readAt, () => res.text());
          continue;
        }
        await discard(res);
        // Read again at the next look, within the same limit.
        refusedRead = res.status;
        if (res.status >= 500) lastLook = new KuduNotAnswering(`Kudu answered ${res.status} when asked for the app's answer.`, { url, status: res.status, ms: io.now() - readAt });
      }
      if (names?.has(`${id}.taken`) && !taken) {
        taken = true;
        request.taken = true;
        say(`  The app took the request ${Math.round(waited / 1000)} s after it was made, and is backing up.`);
        heard("the app is backing up");
        toldAt = io.now();
      }
      // The wait can be minutes (2 for the app to take the request, 10 for its answer): a line
      // every 15 seconds says where it stands.
      if (io.now() - toldAt >= 15_000) {
        const stands = refusedRead !== null ? `the app has answered, but Kudu answered ${refusedRead} when asked for the answer`
          : taken ? "the app is still backing up" : `the app has not taken the request yet${names ? "" : " (Kudu's listing could not be read)"}`;
        say(`  ${Math.round(waited / 1000)} s: ${stands}.`);
        toldAt = io.now();
      }
      if (!taken && waited > T.requestPickup) {
        // Tidy: a request nobody took would be acted on by the next app that starts within 10 minutes.
        try {
          await (await call(vfs(`${folder}${id}.request`), { method: "DELETE", headers: { "if-match": "*" } })).body?.cancel();
        } catch {}
        request = null;
        if (lastLook instanceof KuduNotAnswering) throw lastLook;
        throw new Refused(`The running app did not take the backup request in ${Math.round(T.requestPickup / 60_000)} minutes, so no copy was made. It may be down, or busy with another backup. ${BYTE_COPY_ADVICE}`);
      }
      if (waited > T.backupWait && lastLook instanceof KuduNotAnswering) throw lastLook;
      if (waited > T.backupWait && refusedRead !== null) throw new Refused(`The app answered the backup request, but its answer could not be read in ${Math.round(T.backupWait / 60_000)} minutes: Kudu answered ${refusedRead} when asked for it. ${BYTE_COPY_ADVICE}`);
      if (waited > T.backupWait) throw new Refused(`The app took the backup request but gave no answer in ${Math.round(T.backupWait / 60_000)} minutes. Look at its log (Backup FAILED). ${BYTE_COPY_ADVICE}`);
    }
    const answer = readBackupAnswer(text, askedAt, T);
    if (!answer.ok) throw new Refused(`${answer.text} ${BYTE_COPY_ADVICE}`);
    // The backup's time is the app's clock, which may be up to 30 s off this one: never below zero.
    say(`  The app stored ${answer.name} (${answer.bytes} bytes), taken ${Math.max(0, Math.round((answer.takenAt - askedAt) / 1000))} s after the request.`);
    heard(`confirming ${answer.name} in the backups container and downloading it`);

    // The blob, from the container: it must be there with the size the app gave, and is downloaded.
    const blob = `${backups}/${encodeURIComponent(answer.name)}`;
    const head2 = await call(blob, { method: "HEAD" });
    const length = Number(head2.headers.get("content-length"));
    if (head2.status !== 200 || length !== answer.bytes) {
      throw new Refused(`The backups container answered ${head2.status}${head2.status === 200 ? ` with ${length} bytes, not ${answer.bytes}` : ""} for ${answer.name}. ${BYTE_COPY_ADVICE}`);
    }
    const final = path.join(copiesDir, copyName(io.now(), head));
    partial = `${final}.partial`;
    try {
      const res = await call(blob, { timeoutMs: 15 * 60_000 });
      if (!res.ok) {
        await discard(res);
        throw new Refused(`The backups container answered ${res.status} when asked for ${answer.name}. ${BYTE_COPY_ADVICE}`);
      }
      await readBody(blob, io.now(), () => download(res)).catch((e) => {
        if (!(e instanceof UnreadableBody)) throw e;
        throw new Refused(`The download of ${answer.name} from the backups container did not finish (${fetchErrorText(e.cause)}). ${BYTE_COPY_ADVICE}`);
      });
      const size = fs.statSync(partial).size;
      if (size !== answer.bytes) throw new Refused(`The download of ${answer.name} has ${size} bytes, not ${answer.bytes}. ${BYTE_COPY_ADVICE}`);
      const { verdict, pages } = await checkLocalCopy(partial);
      if (verdict !== "ok") throw new Refused(`The app's backup ${answer.name} fails its check here (${verdict}). Find out why before deploying.`);
      const dropped = keepCopy(final, keep);
      say(`  ${(size / 1e6).toFixed(2)} MB, ${pages} pages, integrity_check ok; a copy of ${answer.name}, which stays in the backups container.`);
      if (dropped) say(`  Deleted ${dropped} older cop${dropped === 1 ? "y" : "ies"}, keeping the newest ${keep}.`);
      return final;
    } finally {
      if (partial) fs.rmSync(partial, { force: true });
      partial = null;
    }
  }

  /**
   * The database file's bytes through Kudu (--byte-copy; before #129, the only way). Kudu reads
   * them without SQLite's locks, so a write that lands meanwhile can tear the copy. The folder is
   * listed before and after, and a copy is kept only when the file did not change and no -journal
   * file (a write under way) was there; then SQLite checks it.
   */
  async function copyDatabase(head, keep) {
    readyCopiesFolder();
    const final = path.join(copiesDir, copyName(io.now(), head));
    let why = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) await io.sleep(3000);
      partial = `${final}.partial`;
      try {
        const before = await json(vfs("data/"));
        const listed = before.find((e) => e.name === "calories.db");
        if (!listed) throw new Refused("There is no data/calories.db on the host.");
        const readAt = io.now();
        const res = await call(vfs("data/calories.db"), { timeoutMs: 15 * 60_000 });
        if (!res.ok) {
          await discard(res);
          const text = `Kudu answered ${res.status} when asked for the database.`;
          if (res.status >= 500) throw new KuduNotAnswering(text, { url: vfs("data/calories.db"), status: res.status, ms: io.now() - readAt });
          throw new Refused(text);
        }
        await readBody(vfs("data/calories.db"), readAt, () => download(res));
        const after = await json(vfs("data/"));
        const quiet = copyWasQuiet(before, after);
        const size = fs.statSync(partial).size;
        if (!quiet.ok || size !== listed.size) {
          why = quiet.ok ? `the copy has ${size} bytes and the file ${listed.size}` : quiet.text.replace(/\.$/, "");
          say(`  Copy ${attempt} not kept: ${why}.`);
          continue;
        }
        const { verdict, pages } = await checkLocalCopy(partial);
        if (verdict !== "ok") throw new Refused(`The copy of the live database fails its check (${verdict}). Find out why before deploying.`);
        const dropped = keepCopy(final, keep);
        say(`  ${(size / 1e6).toFixed(2)} MB, ${pages} pages, integrity_check ok; the file was last written ${listed.mtime}.`);
        if (dropped) say(`  Deleted ${dropped} older cop${dropped === 1 ? "y" : "ies"}, keeping the newest ${keep}.`);
        return final;
      } finally {
        if (partial) fs.rmSync(partial, { force: true });
        partial = null;
      }
    }
    throw new Refused(`Could not get a copy of the database that stood still in 3 tries (${why}). Try again in a minute, or pass --skip-backup.`);
  }

  /**
   * The newest backup in the container, read with this account's Storage Blob Data Reader role:
   * { name, bytes } or null when there is none. Throws when the container cannot be read.
   */
  async function newestBackup() {
    let newest = null;
    let marker = "";
    for (let page = 0; page < 20; page++) {
      const res = await call(`${backups}?restype=container&comp=list&prefix=calories-&maxresults=5000${marker ? `&marker=${encodeURIComponent(marker)}` : ""}`);
      const xml = await res.text();
      if (!res.ok) throw new Error(`${where(backups)} answered ${res.status}${/<Code>([^<]{1,80})<\/Code>/.exec(xml)?.[1] ? ` (${/<Code>([^<]{1,80})<\/Code>/.exec(xml)[1]})` : ""}`);
      const listed = readBlobList(xml);
      for (const b of listed.blobs) if (!newest || b.name > newest.name) newest = b;
      if (!listed.next) return newest;
      marker = listed.next;
    }
    return newest;
  }

  // --- Sending and watching (#75) ---
  /**
   * Sends the zip as Kudu's publish API takes it. async=true makes Kudu answer as soon as it has
   * the zip (az webapp deploy sends no async, so Kudu holds the request until the build ends);
   * the watch below then reads the deployment record, which survives a dropped connection.
   * x-ms-artifact-checksum is the zip's SHA-256 in hex, as az 2.83 sends it for a Linux app;
   * whether Kudu checks it is documented nowhere, so it is sent as az does and relied on for nothing.
   */
  async function send(zip) {
    try {
      const res = await call(`${scm}/api/publish?type=zip&async=true&clean=false`, {
        // sent is set at the last moment before the request goes out, after the stop's freeze (#180):
        // a POST the stop held back was never sent, and the stop must not say it was.
        method: "POST", body: zip, timeoutMs: 5 * 60_000, beforeFetch: () => { sent = true; },
        headers: { "content-type": "application/octet-stream", "x-ms-artifact-checksum": createHash("sha256").update(zip).digest("hex") },
      });
      // Kudu answers an async publish with Location .../api/deployments/latest?... (no id). Its
      // public source adds SCM-DEPLOYMENT-ID only when asked to track the deployment, but the live
      // Kudu sent it unasked on 2026-12-02, naming the build's own record, so it is followed when it
      // comes (chooseOurs) and the record is found in the list when it does not. Both are printed.
      return {
        status: res.status, text: (await res.text()).slice(0, 300),
        location: res.headers.get("location"), trackingId: res.headers.get("scm-deployment-id"),
      };
    } catch (e) {
      return { status: null, text: e.message };
    }
  }

  // Every zip sent this run: the ids Kudu listed just before, when it went, whether Kudu may have
  // taken it, and the SCM-DEPLOYMENT-ID it answered. The first one is what "since our send" means.
  const sends = [];

  /**
   * Kudu's Location header as it is printed. It is only printed, so a value that is not an
   * address is shown as it came (#174: new URL threw on one, and the build went unwatched).
   */
  function showLocation(location) {
    try {
      const u = new URL(location, scm);
      return `Location: ${where(u.href)}${u.search}`;
    } catch {
      return `Location (not an address): ${printable(location)}`;
    }
  }

  /** Sends the zip and, if Kudu may have taken it, watches the build. */
  async function sendAndWatch(zip) {
    let known = new Set();
    try {
      known = new Set((await deployments()).map((d) => d.id));
    } catch {} // then only records received since shortly before sending count as ours
    const sentAt = io.now();
    sends.push({ known, sentAt });
    const answer = await send(zip);
    const verdict = sendVerdict(answer.status);
    sends.at(-1).taken = verdict !== "busy" && verdict !== "refused"; // a refused zip is no send
    sends.at(-1).trackingId = answer.trackingId;
    say(`  Sent at ${utc(sentAt)}; Kudu answered ${answer.status ?? `nothing (${answer.text})`}.`);
    if (answer.location || answer.trackingId) say(`  ${[answer.location && showLocation(answer.location), answer.trackingId && `SCM-DEPLOYMENT-ID: ${printable(answer.trackingId)}`].filter(Boolean).join("; ")}`);
    if (verdict === "refused" && answer.text) say(`  ${answer.text}`);
    if (verdict === "busy" || verdict === "refused") return { verdict, answer, build: null, known, sentAt };
    return { verdict, answer, build: await watchBuild(known, sentAt, answer.trackingId), known, sentAt };
  }

  /**
   * Watches one build until it is done, dead by evidence, or no longer worth waiting for. It
   * follows the build's own record, never Kudu's temporary one (#160): the one SCM-DEPLOYMENT-ID
   * named, when the 202 carried it, or else the newest since the send. Before it calls the
   * build dead it applies the rule above every other: a build received since the first send that
   * succeeded is ours, and one still running means nothing is dead.
   */
  async function watchBuild(known, sentAt, trackingId = null) {
    let record = null;
    let seen = false;
    let misses = 0;
    let lastProgress = NaN;
    let lastHeard = io.now();
    let events = [];
    let eventsAt = -Infinity;
    let downSince = NaN;
    let shown = "";
    let shownAt = -Infinity;
    let latest = "Waiting for Kudu to record the deployment.";
    for (;;) {
      const now = io.now();
      // Every branch below is bounded by this: no watch outlives the time a build may take.
      if (now - sentAt > T.buildGiveUp + T.recordGrace) {
        return { state: "unknown", dead: false, text: `Watched for ${Math.round((now - sentAt) / 60_000)} minutes since the zip was sent. The last word: ${latest.replace(/\.*$/, ".")}`, record };
      }
      let records = null;
      try {
        records = await deployments();
        lastHeard = io.now();
      } catch (e) {
        if (shown !== "unreachable") say(e.local ? `  This machine could not reach Kudu (${e.message}); still watching.` : `  Kudu is not answering (${e.message}); still watching.`);
        shown = "unreachable";
        // A failed read breaks a run of misses: "gone" takes two reads in a row that answered
        // and left the record out (#174: a miss, a 502 and a miss once made "has gone").
        misses = 0;
      }
      if (!records) {
        if (io.now() - lastHeard > T.kuduSilence) return { state: "unknown", dead: false, text: "Kudu has not answered for 10 minutes.", record };
      } else {
        const receiving = records.some((d) => isTemporary(d) && !known.has(d.id) && parseTime(d.received_time) >= sentAt - 2 * 60_000);
        let current = seen ? records.find((d) => d.id === record.id) ?? null : chooseOurs({ records, known, sentAt, trackingId, now }, T).record;
        // A record missing from one read is not gone: only two reads in a row, a few seconds
        // apart, count (an error from Kudu is no read at all).
        if (seen && !current && ++misses < 2) {
          await io.sleep(T.missGap);
          continue;
        }
        if (current) misses = 0;
        if (current) {
          record = current;
          seen = true;
          const p = await buildProgress(record.id);
          if (p > lastProgress || !Number.isFinite(lastProgress)) lastProgress = Number.isFinite(p) ? p : lastProgress;
        }
        let configChangedAt = NaN;
        try {
          configChangedAt = parseTime((await appState()).lastModified);
        } catch {}
        if (seen && now - eventsAt >= 60_000) {
          try {
            events = await activity(parseTime(record.received_time) - 60_000, now);
            eventsAt = now;
          } catch {}
        }
        const verdict = judgeBuild({ record: current, seen, receiving, sentAt, now, lastProgress, configChangedAt, events }, T);
        latest = verdict.text;
        heard(verdict.text);
        // The site's down time counts only while the build is suspect without a break (#174).
        if (verdict.state !== "suspect") downSince = NaN;
        if (verdict.dead) {
          // The rule above every other: what was built or is building since the first send.
          const since = sinceOurSend({ records, known: sends[0].known, sentAt: sends[0].sentAt, now }, T);
          if (since.succeeded) {
            const text = `${verdict.text} But a build received after the zip was sent (${since.succeeded.id.slice(0, 8)}) finished at ${utc(parseTime(since.succeeded.end_time))}: that is ours.`;
            say(`  ${text}`);
            return { state: "done", dead: false, text, record: since.succeeded };
          }
          if (since.running && since.running.id !== current?.id) {
            say(`  ${verdict.text} But build ${since.running.id.slice(0, 8)}, received since the zip was sent, is running: following it.`);
            record = since.running;
            seen = true;
            misses = 0;
            await io.sleep(io.pollMs);
            continue;
          }
          return { ...verdict, record };
        }
        if (verdict.state === "done" || verdict.state === "unknown") return { ...verdict, record };
        let line = verdict.text;
        if (verdict.state === "suspect") {
          // The #75 case: the build may be cut off, and an app with its packages gone crash-loops.
          // Look at the site, and stop for a person when it has been down too long.
          const status = await siteStatus();
          if (status === 200) downSince = NaN;
          else if (!(downSince <= now)) downSince = now;
          line = `${verdict.text} The site answers ${status ?? "nothing"}${status === 200 ? "" : ` (not 200 since ${utc(downSince)})`}.`;
          heard(line);
          if (now - downSince >= T.siteDownLimit) {
            say(`  ${Math.round((now - sentAt) / 1000)} s: ${line}`);
            return { state: "siteDown", dead: false, text: `The build may have been cut off, its record is still open, and the site has not answered 200 since ${utc(downSince)}.`, record };
          }
        }
        const key = line.replace(/; last log line.*$/, "").replace(/\d+ s\b/g, "");
        if (key !== shown || now - shownAt >= 30_000) {
          say(`  ${Math.round((now - sentAt) / 1000)} s: ${line}`);
          shown = key;
          shownAt = now;
        }
      }
      await io.sleep(io.pollMs);
    }
  }

  /**
   * After a build died: sends the zip once more, only when Kudu's record of the first build has
   * ended or gone (while it is open, whatever its log does, a second zip could build beside it),
   * Kudu answers, the app has been settled for 5 minutes, and nothing else is building. While the
   * site is down, an app that keeps starting does not count as unsettled: it is crash-looping on
   * the dead build, and the zip is the fix. A first build that finishes after all is taken.
   * A 409 means Kudu holds a build its list does not show yet (a zip it records late, or one
   * finishing): nothing more is sent for 2 minutes, and a record that appears is followed.
   * Ends with no build when the first one's record is still open after 10 minutes: then a person
   * should look.
   */
  async function resend(zip, first, flags, expected) {
    const deadline = io.now() + T.resendWait;
    let shown = "";
    let open = null;
    let quietUntil = -Infinity;
    let downSince = NaN;
    const wait = (text) => {
      const key = text.replace(/\d+ (s|min) ago/, "");
      if (key !== shown) say(`  Waiting: ${text}`);
      shown = key;
      heard(`waiting: ${text}`);
    };
    for (;;) {
      if (io.now() > deadline) {
        return {
          built: null,
          why: open
            ? `Kudu's record of the first build (${open.id}) is still open, so a second zip was not sent beside it. Look at ${scm}/api/deployments.`
            : "Azure was not ready to take the zip again within 10 minutes.",
        };
      }
      // What stands in the way of a second zip, read fresh: our first build finished after all,
      // or is open; Kudu said 409 lately; another build runs; the app is not settled.
      const blockers = async () => {
        const records = await deployments();
        const ours = firstBuild({ records, first: first.build.record, known: sends[0].known, sentAt: sends[0].sentAt, now: io.now() }, T);
        open = ours.state === "open" ? ours.record : null;
        const status = await siteStatus();
        if (status === 200) downSince = NaN;
        else if (!(downSince <= io.now())) downSince = io.now();
        return {
          ours,
          problems: [
            ...(open ? [`Kudu's record of the first build (${open.id}) is still open; no second zip is sent while it is.`] : []),
            ...(io.now() < quietUntil ? ["Kudu answered 409, so it holds a build; nothing is sent for 2 minutes after that."] : []),
            // Our own open record is the rule just above, at any age; every other build is checked here.
            ...resendProblems({ records: records.filter((d) => !(open && d.id === open.id)), now: io.now() }, T),
            ...checkQuiet({ ...(await appState()), lastStart: await lastStart(), events: [] }, io.now(), { ...flags, siteDownOk: flags.siteDownOk || status !== 200 }, T).problems,
          ],
        };
      };
      try {
        const { ours, problems } = await blockers();
        if (ours.state === "finished") {
          say("  The first build finished after all.");
          return { built: ours.record };
        }
        // Waiting on an open record while the site is down helps nobody: a person must act.
        if (open && io.now() - downSince >= T.siteDownLimit) {
          return { built: null, why: `Kudu's record of the first build (${open.id}) is still open, and the site has not answered 200 since ${utc(downSince)}.` };
        }
        if (!problems.length) {
          // The last look before a second zip: a site that already runs the commit, from an app
          // started since the first send, needs none (#160).
          if (expected) {
            say("  Looking at the site before sending a second zip.");
            const seen = await lookAtSite(expected);
            if (seen.state === "up") return { built: null, landed: true, why: seen.text };
            // The look took about 25 seconds: everything is read again before anything is sent.
            const again = await blockers();
            if (again.ours.state === "finished" || again.problems.length) continue;
          }
          const second = await sendAndWatch(zip);
          if (second.verdict === "busy") {
            quietUntil = io.now() + 2 * 60_000;
          } else if (second.verdict === "refused") {
            return { built: null, why: `Kudu refused the zip (${second.answer.status}).` };
          } else if (second.build.state === "done") {
            return { built: second.build.record };
          } else {
            return { built: null, why: second.build.text };
          }
        } else {
          wait(problems[0]);
        }
      } catch (e) {
        say(`  Waiting for Kudu and Azure to answer (${e.message}).`);
      }
      await io.sleep(30_000);
    }
  }

  /** Watches the site after the build until it runs the new commit steadily, or time runs out. */
  async function watchSite(builtAt, expected, needRestart) {
    const checks = [];
    let restartedAt = NaN;
    let shown = "";
    for (;;) {
      const [status, commit] = await Promise.all([siteStatus(), siteCommit()]);
      const now = io.now();
      checks.push({ at: now, status, commit });
      if (!(restartedAt > builtAt)) {
        const started = await lastStart();
        if (started > builtAt) {
          restartedAt = started;
          say(`  The app started again at ${utc(started)}.`);
        }
      }
      const verdict = judgeSite({ checks, builtAt, restartedAt, expected, needRestart, now }, T);
      if (verdict.state !== "wait") return verdict;
      const line = `the site answers ${status ?? "nothing"}${commit !== undefined ? ` and says it runs ${commit ?? "an unknown commit"}` : ""}`;
      if (line !== shown) say(`  ${Math.round((now - builtAt) / 1000)} s after the build: ${line}`);
      shown = line;
      heard(`${line}.`);
      await io.sleep(Math.min(io.pollMs, 5000));
    }
  }

  /**
   * The last look before any FAILED: what the site itself shows. Answers that name the expected
   * commit, after the app was seen starting since the last zip was sent, are a deploy whatever
   * Kudu's records said (#160); otherwise it says what was seen, for the FAILED message.
   */
  async function lookAtSite(expected, builtAt = NaN) {
    const checks = [];
    // Since the last zip Kudu may have taken, or since a build known to have ended if that is
    // later: an app that started before a build ended may be an older build's process.
    const { sentAt, since } = lookSince({ sends, builtAt });
    for (let i = 0; i < 6; i++) {
      if (i) await io.sleep(5000);
      const [status, commit, started] = await Promise.all([siteStatus(), siteCommit(), lastStart()]);
      checks.push({ at: io.now(), status, commit, lastStart: started });
      const seen = judgeObserved({ checks, expected, sentAt, since }, T);
      if (seen.state === "up") return seen;
    }
    return judgeObserved({ checks, expected, sentAt, since }, T);
  }

  /**
   * How far HEAD is from the commit the site says it runs, for the checks (#174). The site's
   * answer reaches git only when it is plainly a commit's hex digits.
   */
  function fromSite(running, head) {
    if (typeof running !== "string" || !/^[0-9a-f]{7,40}$/.test(running)) return null;
    try {
      git(["rev-parse", "--verify", "--quiet", `${running}^{commit}`]);
    } catch {
      return siteDistance({ running, known: false });
    }
    const [behind, ahead] = git(["rev-list", "--left-right", "--count", `${running}...${head}`]).trim().split(/\s+/).map(Number);
    return siteDistance({ running, known: true, ahead, behind });
  }

  /** Whether a commit has the change of the database that nothing older can run on (NO_GOING_BACK_PAST). */
  function hasNoGoingBack(commit) {
    if (typeof commit !== "string" || !/^[0-9a-f]{7,40}$/.test(commit)) return false;
    try {
      return git(["show", `${commit}:${NO_GOING_BACK_PAST.file}`]).includes(NO_GOING_BACK_PAST.word);
    } catch {
      return false; // not in this clone, or without the file
    }
  }

  // --- Files the repo deleted that the host still has (#72) ---
  function sortHostFiles(files, sha) {
    return classifyHostFiles({
      hostFiles: files,
      deployedFiles: lines(git(["ls-tree", "-r", "--name-only", sha])),
      // --no-renames: a renamed file's old path is a deletion too (git log finds renames by default).
      deletedFiles: lines(git(["log", "--no-renames", "--diff-filter=D", "--name-only", "--format=", sha])),
    });
  }
  function describeHostFiles(sorted) {
    for (const f of sorted.caseOnly) say(`  Left alone, differs from a deployed file only in letter case: ${f}`);
    for (const f of sorted.unknown) say(`  Left alone, never in git: ${f}`);
  }

  // --- The steps ---
  async function run() {
    let flags;
    try {
      flags = parseArgs(argv);
    } catch (e) {
      throw new Refused(e.message);
    }
    if (flags.help) {
      say(USAGE);
      return 0;
    }
    const commonDir = path.resolve(io.root, git(["rev-parse", "--git-common-dir"]).trim());
    lockFile = path.join(commonDir, "snapandlog-deploy.lock");
    lastFile = path.join(commonDir, "snapandlog-last-deploy.json");
    copiesDir = io.copiesDir;
    say(`Snap and Log deploy${flags.dryRun ? ", dry run: nothing will be copied or sent" : ""}, ${utc(io.now())}`);

    // 1. Checks. Every problem is collected, so one run shows them all.
    say("\n1. Checks");
    git(["fetch", "--quiet", "origin", "main"]);
    const head = git(["rev-parse", "HEAD"]).trim();
    const originMain = git(["rev-parse", "origin/main"]).trim();
    const [ahead, behind] = git(["rev-list", "--left-right", "--count", "HEAD...origin/main"]).trim().split(/\s+/).map(Number);
    // Untracked files are not in the zip and cannot be mistaken for it; changed tracked files can.
    const dirty = lines(git(["status", "--porcelain", "--untracked-files=no"])).map((l) => l.slice(3));
    const untracked = lines(git(["status", "--porcelain"])).filter((l) => l.startsWith("??"));
    say(`  Commit ${head.slice(0, 7)}: ${git(["log", "-1", "--format=%s", head]).trim()}`);
    if (untracked.length) say(`  ${untracked.length} untracked file(s) or folder(s) here, which are not deployed (first: ${untracked[0].slice(3)}).`);
    try {
      const last = JSON.parse(fs.readFileSync(lastFile, "utf8"));
      say(`  This script last deployed ${last.commit.slice(0, 7)}, at ${last.at}.`);
    } catch {}
    const problems = checkGit({ dirty, head, originMain, ahead, behind }, flags);
    // Whether the deployed commit can say which commit it is (it has server/version.txt, which
    // git archive stamps): if so, the run ends well only when the site names it.
    let stamped = false;
    try {
      // Git is asked, not one file read: the attribute may be set in any folder's .gitattributes.
      const attribute = git(["check-attr", `--source=${head}`, "export-subst", "--", "server/version.txt"]).trim();
      stamped = attribute.endsWith(": export-subst: set") && git(["ls-tree", "--name-only", head, "server/version.txt"]).trim() !== "";
    } catch {}
    const expected = stamped ? head.slice(0, 7) : null;

    try {
      await token(ARM_AUDIENCE);
      await token(KUDU_AUDIENCE);
      subscription = await io.az(["account", "show", "--query", "id", "-o", "tsv"]);
    } catch (e) {
      throw new Refused(`The Azure CLI is not signed in, or cannot reach Azure. Run az login. (${e.message})`);
    }
    const started = io.now();
    // The copy through the app needs the app to take requests and this account to read the
    // backups container (#129); both are looked at here, so a refusal comes before anything is asked.
    const throughApp = !flags.skipBackup && !flags.byteCopy;
    const [state, events, records, status, running, files, skew, start, data, container] = await Promise.all([
      appState(), activity(started - 15 * 60_000, started), deployments(), siteStatus(), siteCommit(), hostFiles(), clockSkew(), lastStart(),
      json(vfs("data/")),
      throughApp ? newestBackup().then((newest) => ({ newest }), (e) => ({ error: e.message })) : { newest: null },
    ]);
    const quiet = checkQuiet({ ...state, lastStart: start, events }, started, flags, T);
    const busy = checkDeployments(records, started, T);
    const takesRequests = data.some((e) => e.name === "backup-requests" && e.mime === "inode/directory");
    problems.push(...checkClock(skew, T), ...quiet.problems, ...busy.problems, ...checkSite(status, flags), ...checkBackupPath({ takesRequests, container }, flags));
    for (const n of [...quiet.notes, ...busy.notes]) say(`  ${n}`);
    if (throughApp && takesRequests) say("  The running app takes backup requests (data/backup-requests is there).");
    if (container.newest) say(`  The newest backup in the container is ${container.newest.name} (${(container.newest.bytes / 1e6).toFixed(2)} MB, ${Math.round((started - container.newest.takenAt) / 60_000)} min old).`);
    else if (throughApp && !container.error) say("  The backups container holds no backup yet.");
    if (!checkClock(skew, T).length) say(`  This machine's clock is within ${Math.max(1, Math.round(Math.abs(skew) / 1000))} s of Azure's.`);
    say(`  The site answers ${status ?? "nothing"}, and ${running === undefined ? "does not say which commit it runs" : `says it runs ${running ?? "an unknown commit"}`}.`);
    const distance = fromSite(running, head);
    if (distance) say(`  ${distance}`);
    if (!expected) say(`  WARNING: ${head.slice(0, 7)} is from before /api/version and cannot say which commit it is. Success will rest on the app being seen restarting after the build, not on the commit, so another deploy in that window would pass too. Only a rollback (--allow-other-commit) gets here.`);
    const preview = sortHostFiles(files, head);
    for (const f of preview.prune) say(`  On the host, deleted from the repo: ${f}${flags.prune ? " (to be deleted once the new commit runs)" : " (--no-prune: left)"}`);
    describeHostFiles(preview);

    if (!flags.dryRun && !problems.length) {
      try {
        release = takeLock(head);
      } catch (e) {
        problems.push(e.message);
      }
    }
    if (problems.length) {
      say("\nRefused. Nothing was copied or sent:");
      for (const p of problems) say(`  - ${p}`);
      return 1;
    }

    // 2. The database.
    say("\n2. A copy of the live database");
    say(`  Copies are kept in ${copiesDir}. They hold every password hash.`);
    // Where an earlier version of this script put them. Files holding hashes are never moved or
    // deleted without being asked; this only says they are there.
    const oldCopies = path.join(commonDir, "deploy-backups");
    let leftOld = [];
    try {
      leftOld = fs.readdirSync(oldCopies);
    } catch {}
    if (leftOld.length) say(`  ${leftOld.length} file(s) from an earlier version of this script are in ${oldCopies}; they were left as they are. They hold password hashes: delete them when they are no longer wanted.`);
    const db = data.find((e) => e.name === "calories.db");
    const dbSize = db ? `${(db.size / 1e6).toFixed(2)} MB` : "not found";
    if (flags.skipBackup) {
      say(`  ${flags.dryRun ? "Would skip it" : "Skipped"} (--skip-backup). If this deploy damages data, the newest copy is the app's own backup in the container.`);
    } else if (flags.dryRun && flags.byteCopy) {
      say(`  Would copy the bytes of data/calories.db (${dbSize}) there (--byte-copy), open to this account alone,`);
      say(`  check it, and keep the newest ${flags.keep}.`);
    } else if (flags.dryRun) {
      say(`  Would ask the running app for a backup of data/calories.db (${dbSize}), wait for it to be stored in the`);
      say(`  backups container, download it there, open to this account alone, check it, and keep the newest ${flags.keep}.`);
    } else {
      // The copy can take minutes (the app's backup, or a slow download): the heartbeat runs while
      // it does, and stops before the 150-second wait of step 3, which says itself what it is.
      startHeartbeat("waiting for the copy");
      try {
        if (flags.byteCopy) {
          say("  A copy of the file's bytes (--byte-copy).");
          await copyDatabase(head, flags.keep);
        } else {
          await backupThroughApp(head, flags.keep);
        }
      } finally {
        endHeartbeat();
      }
    }

    // 3. The zip, and the last look.
    say("\n3. The zip");
    work = fs.mkdtempSync(path.join(os.tmpdir(), "snapandlog-deploy-"));
    const zipPath = path.join(work, `snapandlog-${head.slice(0, 7)}.zip`);
    git(["archive", "--format=zip", "-o", zipPath, head]);
    const zip = fs.readFileSync(zipPath);
    say(`  git archive of ${head.slice(0, 7)}: ${lines(git(["ls-tree", "-r", "--name-only", head])).length} files, ${(zip.length / 1e6).toFixed(2)} MB.`);
    if (flags.dryRun) {
      say(`  Would wait until ${utc(started + T.activityDelay)}, look once more, and send it to ${scm}/api/publish?type=zip&async=true&clean=false.`);
      say("\nDry run: nothing is in the way.");
      return 0;
    }
    const wait = started + T.activityDelay - io.now();
    if (wait > 0) {
      say(`  Waiting ${Math.ceil(wait / 1000)} s, so that the activity log shows anything that happened before the checks began.`);
      await io.sleep(wait);
    }
    const lateNow = io.now();
    const late = [
      ...checkQuiet({ ...(await appState()), lastStart: await lastStart(), events: await activity(started - 15 * 60_000, lateNow) }, lateNow, flags, T).problems,
      ...checkDeployments(await deployments(), lateNow, T).problems,
    ];
    if (late.length) {
      say("\nRefused at the last look. Nothing was sent:");
      for (const p of late) say(`  - ${p}`);
      return 1;
    }

    // 4. Send it, and once more if the build dies.
    say("\n4. Deploying");
    heard("");
    startHeartbeat("watching");
    const first = await sendAndWatch(zip);
    if (first.verdict === "busy") {
      say("\nRefused by Kudu: another deployment is in progress. Nothing was deployed.");
      return 1;
    }
    if (first.verdict === "refused") {
      say(`\nKudu refused the zip (${first.answer.status}), so nothing was deployed.${[401, 403].includes(first.answer.status) ? " It refused the sign-in: deploy by hand with the steps in docs/deploy.md, and note it on #75." : ""}`);
      return 1;
    }
    let built = first.build.state === "done" ? first.build.record : null;
    // The old process could already name the commit: when the site ran it before the send (a
    // redeploy of what runs), or when a first build that finished stood beside a resent one.
    let needRestart = Boolean(expected) && running === expected;
    // Before any FAILED, the site itself is looked at: a site that names the expected commit from
    // an app started since the last send is a deploy, whatever Kudu's records say (#160).
    const failed = async (why, advice, builtAt = NaN) => {
      say("\nLooking at the site before calling it a failure.");
      const seen = await lookAtSite(expected, builtAt);
      say(`  ${seen.text}`);
      if (seen.state === "up") return null;
      // Every build record since the first send, so a failure never leaves out our own build when
      // the watch followed another (#174: a wrong id and someone else's deploy did that).
      try {
        const mine = sinceSend(await deployments(), sends[0].known, sends[0].sentAt);
        const named = new Set(sends.map((s) => s.trackingId).filter(Boolean));
        say(mine.length ? "  Kudu's build records received since the zip was sent, newest first:" : "  Kudu lists no build record received since the zip was sent.");
        for (const d of mine.slice(0, 5)) say(`    ${describeRecord(d, named)}`);
      } catch (e) {
        say(`  Kudu's build records could not be read (${e.message}).`);
      }
      say(`\nFAILED: ${why}`);
      say(seen.down
        ? "The site is not answering 200: deploy by hand at once (docs/deploy.md), then look at the app's log."
        : advice);
      return 2;
    };
    let rescued = false;
    if (!built) {
      say(`  ${first.build.text}`);
      if (!first.build.dead) {
        const why = first.build.state === "siteDown"
          ? `${first.build.text} Nothing was sent again over the open record.`
          : `${first.build.text} Nothing was sent again over it.`;
        const code = await failed(why, `Look at ${scm}/api/deployments; when the record ends, check https://snapandlog.com/api/version.`);
        if (code) return code;
        rescued = true;
      } else {
        say("  Sending it once more, once no build since the first send is running or done, and Azure is ready (up to 10 minutes).");
        const again = await resend(zip, first, flags, expected);
        built = again.built;
        if (built && built.id !== first.build.record?.id) needRestart = Boolean(expected);
        if (again.landed) {
          say(`  ${again.why} No second zip was sent.`);
          rescued = true;
        } else if (!built) {
          say(`  ${again.why}`);
          const code = await failed("Kudu's records do not show the build finishing.", `Look at ${scm}/api/deployments and the app's log (LogFiles/*_default_docker.log through Kudu), then deploy again.`);
          if (code) return code;
          rescued = true;
        }
      }
    }
    if (!rescued) {
      // Kudu has always written end_time; if it did not, the build counts as ended now.
      const builtAt = Number.isFinite(parseTime(built.end_time)) ? parseTime(built.end_time) : io.now();
      say(`  Build record ${built.id} (received ${utc(parseTime(built.received_time))}, after the send) finished at ${utc(builtAt)}.`);

      // 5. The site.
      say("\n5. The site");
      if (needRestart) say(`  The site may already have run ${expected} before this build, so only answers after the app is seen restarting count.`);
      const result = await watchSite(builtAt, expected, needRestart);
      say(`  ${result.text}`);
      if (result.state !== "up") {
        const code = await failed("the site is not known to run the new commit.", siteDownAdvice({ head: hasNoGoingBack(head), running: hasNoGoingBack(running) }), builtAt);
        if (code) return code;
      }
    }
    fs.writeFileSync(lastFile, JSON.stringify({ commit: head, at: utc(io.now()), deployment: built?.id ?? null }));

    // 6. Files left behind. The new commit runs by now, so a failure here is only reported.
    say("\n6. Files on the host");
    try {
      const sorted = sortHostFiles(await hostFiles(), head);
      for (const f of sorted.prune) {
        if (!flags.prune) {
          say(`  Left on the host (--no-prune): ${f}`);
          continue;
        }
        const res = await call(vfs(`site/wwwroot/${f}`), { method: "DELETE", headers: { "if-match": "*" } });
        await res.body?.cancel();
        say(res.ok || res.status === 404 ? `  Deleted from the host: ${f}` : `  Could not delete ${f}: Kudu answered ${res.status}.`);
      }
      describeHostFiles(sorted);
      if (!sorted.prune.length && !sorted.caseOnly.length && !sorted.unknown.length) say("  Nothing there that the commit does not have, besides Azure's own files.");
    } catch (e) {
      say(`  Could not check them: ${e.message}`);
    }

    say(`\nDeployed ${head.slice(0, 7)} to https://snapandlog.com.`);
    return 0;
  }

  /** The line for a NoAnswer: a fault on this machine is told apart, as for Kudu. */
  function noAnswerLine({ url, ms, cause }) {
    const said = isLocalFetchFault(cause)
      ? `This machine could not reach ${where(url)}: the request failed with ${fetchErrorText(cause)}.`
      : `${where(url)} gave no answer in ${Math.round(ms / 1000)} s (${fetchErrorText(cause)}).`;
    return audienceFor(url) === STORAGE_AUDIENCE ? `${said} ${BYTE_COPY_ADVICE}` : said;
  }

  try {
    // Once a stop has begun, the run ends when its cleanup does, even if the main flow is frozen
    // at a call it may no longer make.
    const code = await Promise.race([run(), stopHasBegun.then(() => stopping).then(() => 130)]);
    if (stopping) { await stopping; return 130; }
    return code;
  } catch (e) {
    // A Ctrl-C has begun: whatever the main flow reaches meanwhile, the run ends as stopped (#180).
    if (stopping) { await stopping; return 130; }
    // Kudu down before anything was sent (#245): said so, with what the site answers, not a stack trace.
    const kuduDown = !sent && e instanceof KuduNotAnswering;
    const site = kuduDown ? await siteStatus() : null;
    if (stopping) { await stopping; return 130; }
    const why = e instanceof Refused ? e.message
      : kuduDown && e.local ? thisMachineFault({ where: where(e.url), error: e.message, site })
      : kuduDown ? kuduNotAnswering({ where: where(e.url), status: e.status, ms: e.ms, error: e.status ? "" : e.message, site })
      : e instanceof UnreadableBody && e.notJson ? `${where(e.url)} answered with a body that is not JSON.`
      : e instanceof UnreadableBody ? `${where(e.url)} answered, but its body did not come whole (${fetchErrorText(e.cause)}).`
      : e instanceof NoAnswer ? noAnswerLine(e)
      : e.stack || e.message;
    if (!sent) say(`\nRefused. Nothing was sent:\n  - ${why}`);
    else say(`\nStopped by an error after the zip was sent: ${e.stack || e.message}\nCheck https://snapandlog.com and ${scm}/api/deployments before doing anything else.`);
    return sent ? 2 : 1;
  } finally {
    stopHeartbeat();
    stopWatching?.();
    cleanUp();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  deploy(process.argv.slice(2), realIo()).then((code) => process.exit(code));
}
