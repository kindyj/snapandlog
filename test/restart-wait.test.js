import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { listenOn } from "./serve.js";

// set-resend-key.ps1, set-fdc-key.ps1 and set-anthropic-key.ps1 wait, after the save, for a process
// other than the one from before it, and, when that wait succeeds with none named then, say they cannot tell. Here steps 2 to 4 of each, as written, run against a stand-in: az and icacls
// are PowerShell functions, the site is a server on 127.0.0.1, and Start-Sleep moves a pretend
// clock that Get-Date reads, so no pause is really waited.

const KEY = "re_test_made_up";
const OLD = "a".repeat(16);
const NEW = "b".repeat(16);
const root = fileURLToPath(new URL("../", import.meta.url));

const shell = ["pwsh", ...(process.platform === "win32" ? ["powershell"] : [])]
  .find((name) => spawnSync(name, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]).status === 0);
// CI must run these: there, a missing PowerShell fails them.
const skip = !shell && !process.env.CI && "PowerShell is not installed";

const HARNESS = `
param($script, $helper, $site)
$ErrorActionPreference = 'Stop'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
$group = 'group'; $app = 'app'; $key = '${KEY}'
$script:clock = [DateTime]'2000-01-01'
function Get-Date { $script:clock }
function Start-Sleep([int]$Seconds) {
    $script:clock = $script:clock.AddSeconds($Seconds)
    Invoke-RestMethod -Uri "\${site}stand-in/sleep?s=$Seconds" | Out-Null
}
function icacls { }
function Invoke-Az([string[]]$azArgs, [string]$secret) {
    if ($azArgs -contains 'set') { Invoke-RestMethod -Uri "\${site}stand-in/save" | Out-Null }
    if ($azArgs -contains 'list') { return '[the key]' }
}
. $helper
$text = [System.IO.File]::ReadAllText($script)
try { . ([scriptblock]::Create($text.Substring($text.IndexOf('# --- 2. ')))) } catch { Write-Host "THREW: $($_.Exception.Message)" }
`;

/**
 * Runs one script's steps 2 to 4. The old process answers until `takes` pretend seconds after the
 * save; after that the new one names itself `newId`. `failed` requests for /api/version fail first.
 * `stale` and `broken` number the requests for /api/config after the restart (from 1) that the old
 * process answers, or that fail. Returns what was printed, the pretend seconds before the save and
 * from the save to the end, and how many times /api/config was asked after the restart.
 */
async function run(name, { takes = 40, oldMail = false, newMail = true, failed = 0, stale = [], broken = [], newId = NEW } = {}) {
  let now = 0;
  let saved = null;
  let configAsks = 0;
  const restarted = () => saved !== null && now - saved >= takes;
  const server = await listenOn(http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (body) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/stand-in/sleep") now += Number(url.searchParams.get("s"));
    if (url.pathname === "/stand-in/save") saved = now;
    if (url.pathname === "/api/version") {
      if (failed > 0) {
        failed -= 1;
        return res.writeHead(503).end();
      }
      return json({ commit: null, process: restarted() ? newId : OLD });
    }
    if (url.pathname === "/api/config") {
      if (!restarted()) return json({ mail: oldMail });
      configAsks += 1;
      if (broken.includes(configAsks)) return res.writeHead(503).end();
      return json({ mail: stale.includes(configAsks) ? oldMail : newMail });
    }
    return json({});
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restart-wait-"));
  try {
    const harness = path.join(dir, "harness.ps1");
    fs.writeFileSync(harness, HARNESS);
    const { stdout, stderr } = await promisify(execFile)(shell, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", harness,
      path.join(root, "scripts", name), path.join(root, "scripts", "wait-for-restart.ps1"),
      `http://127.0.0.1:${server.address().port}/`,
    ], { timeout: 60_000 });
    const said = (stdout + stderr).replace(/\s+/g, " ");
    assert.ok(!said.includes(KEY), "the key is not printed");
    assert.notEqual(saved, null, `the setting was saved: ${said}`);
    return { said, before: saved, seconds: now - saved, configAsks };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
}

const ON = /says email is on/;
const OFF = /says email is off/;
const UNKNOWN = /could not tell whether the process that answers is the restarted app/;
const SCRIPTS = ["set-resend-key.ps1", "set-fdc-key.ps1", "set-anthropic-key.ps1"];
const OTHERS = SCRIPTS.slice(1);

test("an old process that answers for 40 seconds after the save causes no warning", { skip }, async () => {
  const { said, seconds } = await run("set-resend-key.ps1");
  assert.match(said, ON);
  assert.doesNotMatch(said, /WARNING|THREW/);
  assert.ok(seconds >= 40, said);
});

test("a restarted app that says email is off still warns", { skip }, async () => {
  const { said } = await run("set-resend-key.ps1", { oldMail: true, newMail: false });
  assert.match(said, OFF);
  assert.doesNotMatch(said, ON);
});

test("an app that restarts at once is still seen to have restarted", { skip }, async () => {
  const { said } = await run("set-resend-key.ps1", { takes: 0 });
  assert.match(said, ON);
  assert.doesNotMatch(said, /THREW/);
});

for (const stale of [[1], [3], [1, 2]]) {
  test(`/api/config answers from the old process, numbers ${stale} after the restart, do not decide`, { skip }, async () => {
    const { said } = await run("set-resend-key.ps1", { stale });
    assert.match(said, ON);
    assert.doesNotMatch(said, OFF);
  });
}

test("a failed /api/config answer after the restart starts the three over and does not stop the script", { skip }, async () => {
  const { said, configAsks } = await run("set-resend-key.ps1", { broken: [3] });
  assert.match(said, ON);
  assert.doesNotMatch(said, /THREW/);
  assert.equal(configAsks, 6);
});

test("two failed asks before the save are asked again, with a pause after each", { skip }, async () => {
  const { said, before } = await run("set-resend-key.ps1", { failed: 2 });
  assert.match(said, ON);
  assert.doesNotMatch(said, /WARNING|THREW/);
  assert.equal(before, 10);
});

test("with no process named before the save, the Resend script does not say whether email is on", { skip }, async () => {
  const { said } = await run("set-resend-key.ps1", { failed: 3 });
  assert.match(said, /The app did not name its process before the save/);
  assert.match(said, UNKNOWN);
  assert.doesNotMatch(said, ON);
  assert.doesNotMatch(said, OFF);
});

for (const name of OTHERS) {
  test(`${name} says it is done only once the restarted app answers`, { skip }, async () => {
    const { said, seconds } = await run(name);
    assert.match(said, /Done\. The restarted app is answering/);
    assert.ok(seconds >= 40, said);
  });

  test(`${name} with no process named before the save does not say the restarted app answers`, { skip }, async () => {
    const { said } = await run(name, { failed: 3 });
    assert.match(said, UNKNOWN);
    assert.doesNotMatch(said, /Done\./);
  });
}

for (const name of SCRIPTS) {
  test(`${name} with no restarted app in 6 minutes stops with an error`, { skip }, async () => {
    const { said, seconds } = await run(name, { takes: Infinity });
    assert.match(said, /THREW: The key was saved and read back, but 6 minutes passed without three answers/);
    assert.doesNotMatch(said, /Done\./);
    assert.ok(seconds >= 360 && seconds <= 365, `${seconds}: ${said}`);
  });
}

test("an answer whose process is not 16 lowercase hex digits does not count", { skip }, async () => {
  for (const newId of ["B".repeat(16), "b".repeat(17), "not-an-id"]) {
    const { said } = await run("set-resend-key.ps1", { newId });
    assert.match(said, /THREW: .*without three answers in a row from a restarted app/, newId);
  }
});

// Read from the text: a run would have to wait for real to see a request given up on.
test("each request the helper makes has a time limit", () => {
  const asks = fs.readFileSync(path.join(root, "scripts", "wait-for-restart.ps1"), "utf8")
    .split("\n").filter((line) => line.includes("Invoke-RestMethod"));
  assert.ok(asks.length > 0);
  for (const line of asks) assert.match(line, /-TimeoutSec 20\b/);
});

// The runs above load the helper themselves and start at step 2.
test("each of the three scripts loads the helper", () => {
  for (const name of SCRIPTS) {
    const source = fs.readFileSync(path.join(root, "scripts", name), "utf8");
    assert.match(source, /^\. \(Join-Path \$PSScriptRoot 'wait-for-restart\.ps1'\)\r?$/m, name);
  }
});
