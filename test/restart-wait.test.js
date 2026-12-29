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

// The four key scripts wait, after the save, for a process other than the one from before it, and,
// when that wait succeeds with none named then, say they cannot tell; and they save nothing that
// Azure already holds. Here each runs as written from its check of what is saved to its end, against
// a stand-in: az and icacls are PowerShell functions, the site and Kudu are a server on 127.0.0.1,
// and Start-Sleep moves a pretend clock that Get-Date reads, so no pause is really waited. A request
// that stalls is waited for in real time, with the helper's limits made short.

const KEY = "re_test_made_up";
const OLD = "a".repeat(16);
const NEW = "b".repeat(16);
const KEY_ID = "KEYID12345";
const TEAM_ID = "TEAMID1234";
const HELD = "old-made-up-value";
const root = fileURLToPath(new URL("../", import.meta.url));

const shells = ["pwsh", ...(process.platform === "win32" ? ["powershell"] : [])]
  .filter((name) => spawnSync(name, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]).status === 0);
const shell = shells[0];
// CI must run these: there, a missing PowerShell fails them.
const skip = !shell && !process.env.CI && "PowerShell is not installed";

const HARNESS = `
param($script, $helper, $site, $keyFile, $ask, $wait, $az, $skipCheck)
$ErrorActionPreference = 'Stop'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
$group = 'group'; $app = 'app'; $key = '${KEY}'; $KeyId = '${KEY_ID}'; $TeamId = '${TEAM_ID}'
$keyPath = $keyFile
# The -SkipDeployCheck of the script, whose param block is not run here.
$SkipDeployCheck = [switch]($skipCheck -eq 'skip')
$script:clock = [DateTime]'2000-01-01'
function Get-Date { $script:clock }
function Start-Sleep([int]$Seconds) {
    $script:clock = $script:clock.AddSeconds($Seconds)
    Invoke-RestMethod -Uri "\${site}stand-in/sleep?s=$Seconds" | Out-Null
}
function icacls { }
function Invoke-Az([string[]]$azArgs, [string]$secret) {
    if ($azArgs -contains 'get-access-token') {
        Invoke-RestMethod -Uri "\${site}stand-in/token" | Out-Null
        return ('t' * 120)
    }
    if ($azArgs -contains 'set') {
        # Sends on the arguments of the call, those that follow --settings, and, when that is one
        # @file, the file's text.
        $given = @()
        for ($i = [array]::IndexOf($azArgs, '--settings') + 1; $i -lt $azArgs.Count -and $azArgs[$i] -notlike '-*'; $i++) { $given += $azArgs[$i] }
        $file = $null
        if ($given.Count -eq 1 -and $given[0] -like '@*') { $file = [System.IO.File]::ReadAllText($given[0].Substring(1)) }
        $body = @{ arguments = @($azArgs); settings = @($given); file = $file } | ConvertTo-Json -Compress
        Invoke-RestMethod -Method Post -Uri "\${site}stand-in/save" -Body $body | Out-Null
    }
    if ($azArgs -contains 'list') {
        $name = ($azArgs -join ' ') -replace ".*name=='(\\w+)'.*", '$1'
        $value = [string](Invoke-RestMethod -Uri "\${site}stand-in/list?name=$name")
        # As the real one does.
        if ($secret) { $value = $value.Replace($secret, '[the key]') }
        return $value
    }
}
. $helper
# The script's own Invoke-Az, running a stand-in for az.
if ($az) {
    $own = [regex]::Match([System.IO.File]::ReadAllText($script), '(?ms)^function Invoke-Az\\(.*?^\\}').Value
    . ([scriptblock]::Create($own))
    $azPython = $az
}
if ($ask) { $AskSeconds = [double]$ask }
if ($wait) { $WaitSeconds = [double]$wait }
$text = [System.IO.File]::ReadAllText($script).Replace('https://snapandlog.scm.azurewebsites.net/', "\${site}kudu/")
$text = $text.Substring($text.IndexOf('# --- Is it saved already?'))
# Never the real Kudu.
if ($text.Contains('scm.azurewebsites')) { throw 'The real Kudu is still named.' }
try { . ([scriptblock]::Create($text)) } catch { Write-Host "THREW: $($_.Exception.Message)" }
if ($az) { Write-Host "ERRORS KEPT: $($Error | Out-String)" }
`;

/**
 * Runs one script. The old process answers until `takes` pretend seconds after the save; after that
 * the new one names itself `newId`. `failed` requests for /api/version fail first. `stale` and
 * `broken` number the requests for /api/config after the restart (from 1) that the old process
 * answers, or that fail. `held` is what Azure holds before the save, by setting name, where it is not
 * HELD. `deploying` has Kudu report a deploy under way. `deploys` gives what Kudu lists, called when
 * it is asked. `kuduStatus` has Kudu answer with that HTTP status. `kuduDown` has Kudu close the
 * connection with no answer. `skipCheck` runs the script as with -SkipDeployCheck. `stall` says which requests get
 * headers and the start of a body and nothing more. `keyFile` gives the script a key file. Returns what was
 * printed, the pretend seconds before the save and from the save to the end, how many times
 * /api/config was asked after the restart, the requests in order, whether the key file is left, and,
 * for each save, what az was given.
 */
async function run(name, {
  takes = 40, oldMail = false, newMail = true, failed = 0, stale = [], broken = [], newId = NEW,
  held = {}, deploying = false, deploys, kuduStatus, kuduDown = false, skipCheck = false, stall = () => false, ask = "", wait = "", keyFile = false, using = shell, az = "",
} = {}) {
  let now = 0;
  let saved = null;
  let configAsks = 0;
  const writes = [];
  const events = [];
  const agents = [];
  const restarted = () => saved !== null && now - saved >= takes;
  const stored = SAME(name);
  const server = await listenOn(http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (body) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const word = url.pathname.split("/").pop();
    if (word !== "sleep") events.push(word === "deployments" ? "kudu" : word);
    if (url.pathname === "/stand-in/sleep") now += Number(url.searchParams.get("s"));
    if (url.pathname === "/stand-in/save") {
      saved = now;
      let body = "";
      req.setEncoding("utf8").on("data", (part) => { body += part; });
      return req.on("end", () => {
        try {
          writes.push(JSON.parse(body));
        } catch {
          writes.push(body);
        }
        json({});
      });
    }
    if (url.pathname === "/stand-in/list") {
      const setting = url.searchParams.get("name");
      const value = (saved !== null ? stored[setting] : held[setting]) ?? HELD;
      return res.writeHead(200, { "Content-Type": "text/plain" }).end(`${value}\n`);
    }
    if (url.pathname === "/kudu/api/deployments") {
      if (kuduDown) return req.socket.destroy();
      // The body is an empty list, so that only the status says that this is no answer.
      if (kuduStatus) return res.writeHead(kuduStatus, { "Content-Type": "application/json" }).end("[]");
      if (deploys) return json(deploys());
      return json(deploying ? [{ complete: false, received_time: new Date().toISOString() }] : []);
    }
    if (url.pathname.startsWith("/api/")) {
      agents.push(req.headers["user-agent"]);
      if (stall({ path: url.pathname, saved: saved !== null, nth: events.filter((e) => e === word).length })) {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
        return res.write("{");
      }
    }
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
    const standIn = path.join(dir, "az-stand-in.ps1");
    if (az) fs.writeFileSync(standIn, az);
    const file = path.join(dir, "made-up-key.txt");
    if (keyFile) fs.writeFileSync(file, KEY);
    const { stdout, stderr } = await promisify(execFile)(using, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", harness,
      path.join(root, "scripts", name), path.join(root, "scripts", "wait-for-restart.ps1"),
      `http://127.0.0.1:${server.address().port}/`, keyFile ? file : "", String(ask), String(wait), az ? standIn : "",
      skipCheck ? "skip" : "",
    ], { timeout: 60_000 });
    const said = (stdout + stderr).replace(/\s+/g, " ");
    assert.ok(!said.includes(KEY), "the key is not printed");
    assert.ok(!said.includes(HELD), "the value Azure held is not printed");
    for (const agent of agents) assert.match(agent ?? "", /^Mozilla\/5\.0 \(Windows NT[^)]*\) PowerShell\/\d+\.\d+/);
    return {
      said, events, configAsks, writes, saved: saved !== null, keyFileLeft: fs.existsSync(file),
      before: saved, seconds: saved === null ? null : now - saved,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.closeAllConnections();
    server.close();
  }
}

const ON = /says email is on/;
const OFF = /says email is off/;
const UNKNOWN = /could not tell whether the process that answers is the restarted app/;
const APPLE = "set-apple-signin-key.ps1";
const SCRIPTS = ["set-resend-key.ps1", "set-fdc-key.ps1", "set-anthropic-key.ps1", APPLE];
const OTHERS = SCRIPTS.slice(1);
const DONE = { "set-resend-key.ps1": ON };
for (const name of OTHERS) DONE[name] = /Done\. (The settings are saved and t|T)he restarted app is answering/;
const ALREADY = /Azure already holds this key.*so nothing was saved/;
// Deployments as Kudu lists them, made when it is asked, so many seconds old.
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
const FINISHED = (seconds) => ({ complete: true, received_time: ago(seconds + 300), end_time: ago(seconds) });
const UNFINISHED = (seconds) => ({ complete: false, received_time: ago(seconds), end_time: null });
// Listed before and after the one a test is about: one that refuses nothing.
const OLDER = () => FINISHED(86_400);
// What Azure holds when it already holds all that the script would save: its own settings only.
const SAME = (name) => ({
  "set-resend-key.ps1": { RESEND_API_KEY: KEY },
  "set-fdc-key.ps1": { FDC_API_KEY: KEY },
  "set-anthropic-key.ps1": { ANTHROPIC_API_KEY: KEY },
  [APPLE]: { APPLE_SIGNIN_KEY: KEY, APPLE_SIGNIN_KEY_ID: KEY_ID, APPLE_TEAM_ID: TEAM_ID },
})[name];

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

for (const name of SCRIPTS) {
  test(`${name}: an app that restarts at once is still seen to have restarted`, { skip }, async () => {
    const { said } = await run(name, { takes: 0 });
    assert.match(said, DONE[name]);
    assert.doesNotMatch(said, /THREW/);
  });

  test(`${name} asks for the old process before the deploy check, and saves right after that check`, { skip }, async () => {
    const { events } = await run(name);
    const upToSave = events.slice(0, events.indexOf("save") + 1);
    assert.deepEqual(upToSave, ["list", "version", "token", "kudu", "save"]);
  });

  test(`${name} saves nothing while a deploy is under way, whether or not Azure holds the value`, { skip }, async () => {
    for (const held of [{}, SAME(name)]) {
      const { said, saved, keyFileLeft } = await run(name, { deploying: true, held, keyFile: true });
      assert.match(said, /THREW: A deploy received at .* is still running/);
      assert.equal(saved, false, said);
      assert.equal(keyFileLeft, true, said);
    }
  });

  test(`${name} saves nothing that Azure already holds, and does not wait for a restart`, { skip }, async () => {
    const { said, saved, events } = await run(name, { held: SAME(name), takes: Infinity });
    assert.match(said, ALREADY);
    assert.match(said, /do not deploy until/);
    assert.doesNotMatch(said, /THREW|Done\./);
    assert.equal(saved, false, said);
    assert.deepEqual(events, [...(name === APPLE ? ["list", "list", "list"] : ["list"]), "token", "kudu"]);
  });

  test(`${name} saves nothing when Kudu cannot be asked about a deploy, whether or not Azure holds the value`, { skip }, async () => {
    for (const held of [{}, SAME(name)]) {
      const { said, saved, events, keyFileLeft } = await run(name, { kuduDown: true, held, keyFile: true });
      assert.match(said, /THREW: Could not ask Kudu whether a deploy is under way\. Nothing was changed\. In an emergency, run again with -SkipDeployCheck\./);
      assert.ok(events.includes("kudu"), said);
      assert.equal(saved, false, said);
      assert.equal(keyFileLeft, true, said);
    }
  });

  test(`${name} saves nothing when Kudu answers with an error status, whether or not Azure holds the value`, { skip }, async () => {
    for (const [kuduStatus, held] of [[503, {}], [503, SAME(name)], [401, {}]]) {
      const { said, saved, events, keyFileLeft } = await run(name, { kuduStatus, held, keyFile: true });
      assert.match(said, /THREW: Could not ask Kudu whether a deploy is under way\. Nothing was changed\./);
      assert.ok(events.includes("kudu"), said);
      assert.equal(saved, false, said);
      assert.equal(keyFileLeft, true, said);
    }
  });

  // The script reads the real clock. A deploy only gets older while it does, so the side that saves
  // can sit just past a limit.
  test(`${name} saves once a deploy finished more than 2 minutes ago`, { skip }, async () => {
    const { said, saved } = await run(name, { deploys: () => [OLDER(), FINISHED(125), OLDER()] });
    assert.equal(saved, true, said);
    assert.match(said, DONE[name]);
    assert.doesNotMatch(said, /THREW/);
  });

  test(`${name} saves when a deploy that has not finished was received more than 30 minutes ago`, { skip }, async () => {
    const { said, saved } = await run(name, { deploys: () => [OLDER(), UNFINISHED(30 * 60 + 5), OLDER()] });
    assert.equal(saved, true, said);
    assert.match(said, DONE[name]);
    assert.doesNotMatch(said, /THREW/);
  });

  // Past the hour, the minutes part of each of these ages is inside its limit, though the age is not.
  for (const [what, deploy] of [
    ["finished 60 minutes 30 seconds ago", () => FINISHED(60 * 60 + 30)],
    ["has not finished and was received 65 minutes ago", () => UNFINISHED(65 * 60)],
  ]) {
    test(`${name} saves when a deploy ${what}`, { skip }, async () => {
      const { said, saved } = await run(name, { deploys: () => [OLDER(), deploy(), OLDER()] });
      assert.equal(saved, true, said);
      assert.match(said, DONE[name]);
      assert.doesNotMatch(said, /THREW/);
    });
  }

  test(`${name} saves each of its settings once, with its own value`, { skip }, async () => {
    const { said, writes } = await run(name);
    assert.equal(writes.length, 1, said);
    const [{ arguments: args, settings, file }] = writes;
    assert.equal(args.filter((arg) => arg.startsWith("--settings")).length, 1, said);
    assert.equal(settings.length, 1, said);
    assert.match(settings[0], /^@/);
    for (const value of Object.values(SAME(name))) {
      assert.ok(!args.some((arg) => arg.includes(value)), "a saved value is an argument of the call");
    }
    assert.deepEqual(JSON.parse(file), SAME(name), said);
  });

  for (const [when, situation] of [
    ["Kudu cannot be asked", { kuduDown: true }],
    ["a deploy is under way", { deploying: true }],
  ]) {
    test(`${name} with -SkipDeployCheck does not ask about a deploy, warns, and saves when ${when}`, { skip }, async () => {
      const { said, saved, events } = await run(name, { ...situation, skipCheck: true });
      assert.deepEqual(events.filter((event) => event === "token" || event === "kudu"), [], said);
      assert.match(said, /WARNING: Not checking whether a deploy is under way \(-SkipDeployCheck\)\. If one is, saving the setting cuts it off, and the site is down until it is deployed again\./);
      assert.equal(saved, true, said);
      assert.match(said, DONE[name]);
      assert.doesNotMatch(said, /THREW/);
    });
  }
}

// Both PowerShells are run, since each reads Kudu's times in its own way. The script reads the real
// clock, so each deploy here is left 20 seconds or more short of its limit.
for (const using of shells.length ? shells : [undefined]) {
  for (const name of SCRIPTS) {
    test(`${using}: ${name} saves nothing for 2 minutes after a deploy finished`, { skip }, async () => {
      const { said, saved } = await run(name, { using, deploys: () => [OLDER(), FINISHED(100), OLDER()] });
      assert.match(said, /THREW: A deploy finished at .* and the app is restarting\. Nothing was changed\./);
      assert.equal(saved, false, said);
    });

    test(`${using}: ${name} saves nothing for 30 minutes after a deploy that has not finished was received`, { skip }, async () => {
      const { said, saved } = await run(name, { using, deploys: () => [OLDER(), UNFINISHED(29.5 * 60), OLDER()] });
      assert.match(said, /THREW: A deploy received at .* is still running/);
      assert.equal(saved, false, said);
    });
  }
}

for (const name of ["set-resend-key.ps1", "set-fdc-key.ps1", "set-anthropic-key.ps1"]) {
  test(`${name} saves a value that only contains the new one`, { skip }, async () => {
    const { said, saved } = await run(name, { held: Object.fromEntries(Object.entries(SAME(name)).map(([s, v]) => [s, `${v}x`])) });
    assert.equal(saved, true, said);
  });
}

for (const setting of ["APPLE_SIGNIN_KEY", "APPLE_SIGNIN_KEY_ID", "APPLE_TEAM_ID"]) {
  // Different by one character more, so that only the whole value counts as the same.
  test(`${APPLE} saves when ${setting} alone is different`, { skip }, async () => {
    const { said, saved } = await run(APPLE, { held: { ...SAME(APPLE), [setting]: `${SAME(APPLE)[setting]}x` } });
    assert.equal(saved, true, said);
    assert.match(said, DONE[APPLE]);
  });
}

// The ids given are in capitals; what Azure holds differs from one of them in one letter's case.
for (const [setting, stored] of [
  ["APPLE_SIGNIN_KEY_ID", `k${KEY_ID.slice(1)}`],
  ["APPLE_TEAM_ID", `t${TEAM_ID.slice(1)}`],
]) {
  test(`${APPLE} saves when the stored ${setting} differs only in the case of a letter`, { skip }, async () => {
    const { said, saved } = await run(APPLE, { held: { ...SAME(APPLE), [setting]: stored } });
    assert.equal(saved, true, said);
    assert.match(said, DONE[APPLE]);
    assert.doesNotMatch(said, ALREADY);
  });
}

test("the Resend script deletes the key file when Azure already held the key", { skip }, async () => {
  const { said, keyFileLeft } = await run("set-resend-key.ps1", { held: SAME("set-resend-key.ps1"), keyFile: true });
  assert.match(said, /Deleted the key file/);
  assert.equal(keyFileLeft, false, said);
});

test("the Resend script deletes the key file after a save, and leaves it when the wait fails", { skip }, async () => {
  assert.equal((await run("set-resend-key.ps1", { keyFile: true })).keyFileLeft, false);
  assert.equal((await run("set-resend-key.ps1", { keyFile: true, takes: Infinity })).keyFileLeft, true);
});

test("the Apple script leaves its key file, saved or not", { skip }, async () => {
  for (const held of [{}, SAME(APPLE)]) {
    const { said, keyFileLeft } = await run(APPLE, { held, keyFile: true });
    assert.match(said, /The key file is still at/);
    assert.equal(keyFileLeft, true, said);
  }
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

test("three failed /api/config answers in a row after the restart are not an answer", { skip }, async () => {
  const { said } = await run("set-resend-key.ps1", { broken: [1, 2, 3] });
  assert.match(said, ON);
  assert.doesNotMatch(said, OFF);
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
    assert.match(said, DONE[name]);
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

// A stalled answer: headers and the start of a body, then nothing. Both PowerShells are run, since
// each gives up on a request in its own way.
for (const using of shells.length ? shells : [undefined]) {
  test(`${using}: a stalled /api/version before the save is given up on and asked again`, { skip }, async () => {
    const { said } = await run("set-resend-key.ps1", {
      using, ask: 2, stall: ({ path: asked, saved }) => asked === "/api/version" && !saved,
    });
    assert.match(said, /The app did not name its process before the save/);
    assert.match(said, UNKNOWN);
  });

  test(`${using}: a stalled /api/config after the restart starts the three over`, { skip }, async () => {
    const { said } = await run("set-resend-key.ps1", {
      using, ask: 2, takes: 0, stall: ({ path: asked, nth }) => asked === "/api/config" && nth === 1,
    });
    assert.match(said, ON);
    assert.doesNotMatch(said, /THREW/);
  });

  test(`${using}: a stalled first /api/version after the save is given up on and the wait goes on`, { skip }, async () => {
    const { said } = await run("set-resend-key.ps1", {
      using, ask: 2, takes: 0, stall: ({ path: asked, saved, nth }) => asked === "/api/version" && saved && nth === 2,
    });
    assert.match(said, ON);
    assert.doesNotMatch(said, /THREW/);
  });

  // With the limit on one request far longer than the run may take, only the time left ends these.
  for (const stalled of ["/api/version", "/api/config"]) {
    test(`${using}: a stalled ${stalled} is not waited for past the end of the wait`, { skip }, async () => {
      const { said } = await run("set-resend-key.ps1", {
        using, ask: 600, wait: 3, takes: 0, stall: ({ path: asked, saved }) => saved && asked === stalled,
      });
      assert.match(said, /THREW: .*without three answers in a row from a restarted app/);
    });
  }
}

// The time left can come out just below 0, and -1 milliseconds means "no end" to .NET.
for (const using of shells.length ? shells : [undefined]) {
  test(`${using}: a request with no time left is not waited for`, { skip }, async () => {
    const server = await listenOn(http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
      res.write("{");
    }));
    try {
      const helper = path.join(root, "scripts", "wait-for-restart.ps1");
      const ask = `$ErrorActionPreference = 'Stop'; . '${helper.replaceAll("'", "''")}'; $null = Get-Answer 'http://127.0.0.1:${server.address().port}/' -0.001; 'ENDED'`;
      const { stdout } = await promisify(execFile)(using, [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ask,
      ], { timeout: 30_000 });
      assert.match(stdout, /ENDED/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
}

// az can print what was asked for and still fail, and what Azure holds before the save is not the
// new key, so blanking the new key would not hide it. Each read is made to fail in turn, the reads
// before it answering with what the script would save.
const STORED = "zzq-old-stored-zzq-placeholder";
const PARTS = Array.from({ length: STORED.length - 7 }, (_, i) => STORED.slice(i, i + 8));
const FAILING_READS = [
  ["set-resend-key.ps1", "RESEND_API_KEY"],
  ["set-fdc-key.ps1", "FDC_API_KEY"],
  ["set-anthropic-key.ps1", "ANTHROPIC_API_KEY"],
  ...["APPLE_SIGNIN_KEY", "APPLE_SIGNIN_KEY_ID", "APPLE_TEAM_ID"].map((setting) => [APPLE, setting]),
];
for (const using of shells.length ? shells : [undefined]) {
  for (const [name, setting] of FAILING_READS) {
    test(`${using}: ${name}: a failed read of ${setting} before the save prints nothing az said`, { skip }, async () => {
      const az = [
        `if (($args -join ' ') -match "name=='${setting}'") { '${STORED}'; exit 1 }`,
        `if (($args -join ' ') -match "name=='APPLE_SIGNIN_KEY_ID'") { '${KEY_ID}'; exit 0 }`,
        `'${KEY}'; exit 0`,
      ].join("\n");
      const { said, saved } = await run(name, { using, az });
      assert.deepEqual(PARTS.filter((part) => said.includes(part)), [], said);
      assert.ok(said.includes(`THREW: Could not read the setting ${setting} from Azure. Nothing was changed.`), said);
      assert.equal(saved, false, said);
    });
  }
}

// The script's own Invoke-Az runs here, so its failure is the real one. The stand-in az holds some
// other value, so that there is something to save, and tells the server of a save.
for (const name of SCRIPTS) {
  test(`${name} saves nothing when az cannot give a token for Kudu`, { skip }, async () => {
    const az = [
      "$all = $args -join ' '",
      "if ($all -match 'get-access-token') { 'made-up az error'; exit 1 }",
      "if ($all -match 'appsettings set') { Invoke-RestMethod -Uri \"${site}stand-in/save\" -Method Post -Body '{}' | Out-Null; exit 0 }",
      "'some-other-value'; exit 0",
    ].join("\n");
    const { said, saved, events } = await run(name, { az });
    assert.match(said, /THREW: az account get-access-token --resource failed:/);
    assert.ok(!events.includes("kudu"), said);
    assert.equal(saved, false, said);
  });
}

// Read from the text: the runs above shorten these.
test("one request is waited for 20 seconds, and the restart for 6 minutes", () => {
  const source = fs.readFileSync(path.join(root, "scripts", "wait-for-restart.ps1"), "utf8");
  assert.match(source, /^\$AskSeconds = 20\b/m);
  assert.match(source, /^\$WaitSeconds = 360\b/m);
});

// The runs above set the switch's value themselves, and start at the marker.
test("above where the harness starts, each key script names -SkipDeployCheck only in comment lines and in its declaration, a switch with no default", () => {
  const declaration = /^ *\[switch\]\$SkipDeployCheck,?\r?$/;
  for (const name of SCRIPTS) {
    const source = fs.readFileSync(path.join(root, "scripts", name), "utf8");
    assert.match(source, new RegExp(declaration, "m"), name);
    assert.doesNotMatch(source, /\$SkipDeployCheck\s*=/i, name);
    const marker = source.indexOf("# --- Is it saved already?");
    assert.ok(marker >= 0, `${name}: the line the harness starts at is missing`);
    const naming = source.slice(0, marker).split("\n").filter((line) => /SkipDeployCheck/i.test(line));
    for (const line of naming) assert.ok(/^\s*#/.test(line) || declaration.test(line), `${name}: ${line.trim()}`);
    assert.equal(naming.filter((line) => declaration.test(line)).length, 1, name);
  }
});

// The runs above load the helper themselves and start part-way down each script.
test("each of the key scripts loads the helper", () => {
  for (const name of SCRIPTS) {
    const source = fs.readFileSync(path.join(root, "scripts", name), "utf8");
    assert.match(source, /^\. \(Join-Path \$PSScriptRoot 'wait-for-restart\.ps1'\)\r?$/m, name);
  }
});
