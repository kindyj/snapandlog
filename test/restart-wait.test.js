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

// The scripts that put a key in the live app's settings wait for the restarted app before they
// say what it does. Here steps 2 to 4 of each, as written, run against a stand-in: az and icacls
// are PowerShell functions, the site is a server on 127.0.0.1, and Start-Sleep moves a pretend
// clock, so nothing really waits.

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
 * save. `failed` requests for /api/version fail first. `stale` numbers the requests for /api/config
 * after the restart (from 1) that the old process answers. Returns what was printed and the pretend seconds from
 * the save to the end.
 */
async function run(name, { takes = 40, oldMail = false, newMail = true, failed = 0, stale = [] } = {}) {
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
      return json({ commit: null, process: restarted() ? NEW : OLD });
    }
    if (url.pathname === "/api/config") return json({ mail: restarted() && !stale.includes((configAsks += 1)) ? newMail : oldMail });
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
    return { said, seconds: now - saved };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
}

const ON = /says email is on/;
const OFF = /says email is off/;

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

for (const nth of [1, 3]) {
  test(`an answer from the old process, number ${nth} after the restart, does not decide`, { skip }, async () => {
    const { said } = await run("set-resend-key.ps1", { stale: [nth] });
    assert.match(said, ON);
    assert.doesNotMatch(said, OFF);
  });
}

test("a failed first ask before the save is asked again", { skip }, async () => {
  const { said } = await run("set-resend-key.ps1", { failed: 1 });
  assert.match(said, ON);
  assert.doesNotMatch(said, /WARNING|THREW/);
});

test("with no restarted app in 6 minutes the script stops with an error", { skip }, async () => {
  const { said, seconds } = await run("set-resend-key.ps1", { takes: Infinity });
  assert.match(said, /THREW: The key was saved, but no restarted app/);
  assert.doesNotMatch(said, /Done\./);
  assert.ok(seconds >= 360, said);
});

for (const name of ["set-fdc-key.ps1", "set-anthropic-key.ps1"]) {
  test(`${name} says it is done only once the restarted app answers`, { skip }, async () => {
    const { said, seconds } = await run(name);
    assert.match(said, /Done\. The restarted app is answering/);
    assert.ok(seconds >= 40, said);
  });
}

// The runs above load the helper themselves and start at step 2.
test("each script loads the helper", () => {
  for (const name of ["set-resend-key.ps1", "set-fdc-key.ps1", "set-anthropic-key.ps1"]) {
    const source = fs.readFileSync(path.join(root, "scripts", name), "utf8");
    assert.match(source, /^\. \(Join-Path \$PSScriptRoot 'wait-for-restart\.ps1'\)\r?$/m, name);
  }
});
