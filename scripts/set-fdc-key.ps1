# Puts a USDA FoodData Central API key into the live app's settings on Azure
# (FDC_API_KEY on web app "snapandlog", resource group "calorie-tracker").
# With it set, a barcode that Open Food Facts does not know is looked up at
# USDA; without it USDA is never asked.
#
# The key is a free api.data.gov key: https://fdc.nal.usda.gov/api-key-signup/
#
# Run it yourself in a PowerShell window, from anywhere:
#     <this repository>\scripts\set-fdc-key.ps1
#
# If the key must change at once (a leaked key) while Kudu cannot be reached,
# add -SkipDeployCheck: it skips the check that no deploy is under way, and
# says so.
#
# The key is typed (or pasted) at a hidden prompt, so it never appears on
# screen, in a command line or in shell history. It reaches `az` through a
# file that only this Windows account can read, and that file is deleted
# before the script ends.
#
# What it does, in order:
#   1. Asks USDA whether the key works. A key USDA refuses is never uploaded.
#      Then refuses if a deploy is running or finished in the last 2 minutes.
#   2. Saves it as the app setting. This restarts the app (about a minute).
#      When Azure already holds this very key, nothing is saved: the script
#      says so and ends here, after the deploy check.
#   3. Reads the setting back and compares it with what was typed, without
#      printing either.
#   4. Waits, up to 6 minutes, for a process other than the one that answered before
#      the save. If no process was named
#      before the save and the wait succeeds, says that it cannot tell.
#
# Do NOT deploy for 5 minutes after this script ends. A deploy sent while the
# app is restarting is cut off mid-build and takes the site down (see "Never
# change an app setting and deploy back to back" in docs/deploy.md).

param(
    # Skips the check that no deploy is under way. Only for an emergency key
    # change while Kudu cannot be reached: a deploy running meanwhile is cut off.
    [switch]$SkipDeployCheck
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$group = 'calorie-tracker'
$app = 'snapandlog'
# The app's own azurewebsites.net address answers 403 to everyone but
# Cloudflare, so the check goes through the public address.
$site = 'https://snapandlog.com/'
. (Join-Path $PSScriptRoot 'wait-for-restart.ps1')

# az is run as its own python.exe, which is all az.cmd does. Going through
# az.cmd fails on this machine: PowerShell starts a .cmd as
# cmd /c ""C:\Program Files\...\az.cmd" ...", and the cmd AutoRun line in
# HKCU\Software\Microsoft\Command Processor chokes on the quotes in that
# ("account was unexpected at this time").
$azCmd = (Get-Command az.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $azCmd) { throw 'The Azure CLI (az) is not installed or not on PATH.' }
$azPython = Join-Path (Split-Path -Parent (Split-Path -Parent $azCmd)) 'python.exe'
if (-not (Test-Path $azPython)) { throw "Cannot find the Azure CLI's python.exe at $azPython." }
$env:AZ_INSTALLER = 'MSI'

# Runs az and returns its output with the key blanked out, so that nothing az
# says, an error included, can put the key on screen.
# With $onFailure, a failure is that message alone, with none of az's output.
function Invoke-Az([string[]]$azArgs, [string]$secret, [string]$onFailure) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'   # az writes warnings to stderr
    try {
        $out = (& $azPython -IBm azure.cli @azArgs 2>&1 | Out-String)
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
    }
    if ($code -ne 0 -and $onFailure) {
        $out = $null
        throw $onFailure
    }
    if ($secret) { $out = $out.Replace($secret, '[the key]') }
    if ($code -ne 0) { throw "az $($azArgs[0..2] -join ' ') failed:`n$out" }
    return $out
}

# --- Signed in to Azure? ---------------------------------------------------
Invoke-Az @('account', 'show', '--query', 'name', '-o', 'tsv') $null | Out-Null

# --- The key ---------------------------------------------------------------
$secure = Read-Host -Prompt 'USDA FoodData Central API key' -AsSecureString
$key = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
if (-not $key) { throw 'The key was empty. Nothing was changed.' }
if ($key -match '\s') { throw 'The key contains a space or line break. Nothing was changed.' }
if ($key -eq 'DEMO_KEY') { throw 'DEMO_KEY allows only 30 requests an hour. Sign up for a real key. Nothing was changed.' }

# --- 1. Does USDA accept it? -----------------------------------------------
# The key goes in a header, not in the address, so an error that quotes the
# address cannot show it. The search is the one server/barcode.js makes.
Write-Host 'Asking USDA whether the key works...'
try {
    Invoke-RestMethod -Uri 'https://api.nal.usda.gov/fdc/v1/foods/search?query=cheddar&dataType=Branded&pageSize=1' `
        -Headers @{ 'X-Api-Key' = $key } -TimeoutSec 30 | Out-Null
} catch {
    $status = $null
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    if ($status -eq 403) { throw 'USDA did not accept the key (HTTP 403). Nothing was changed.' }
    if ($status -eq 429) { throw 'USDA says the key is over its hourly limit (HTTP 429). Try again in an hour. Nothing was changed.' }
    throw "Could not check the key with USDA (HTTP $status). Nothing was changed."
}
Write-Host '  It works.'

# --- Is it saved already? ----------------------------------------------------
# Azure documents a restart when a setting is added, removed or edited, and says
# nothing of a save that changes nothing, so step 4 could wait for a restart
# that never comes. Such a save is not made.
# The value is compared as step 3 compares it. A failed read ends with a message
# that carries none of az's output.
$live = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                     '--query', "[?name=='FDC_API_KEY'].value | [0]", '-o', 'tsv') $key `
                   'Could not read the setting FDC_API_KEY from Azure. Nothing was changed.').Trim()
$alreadySaved = [string]::Equals($live, '[the key]', [StringComparison]::Ordinal)
$live = $null

# Asked before the deploy check, so that nothing slow comes between that check
# and the save: the id of the process that answers now, for step 4.
$oldProcess = $null
if (-not $alreadySaved) { $oldProcess = Get-OldProcess $site }

# --- Is a deploy under way? ------------------------------------------------
# Saving a setting restarts Kudu, the build service, and a build running then
# is cut off and takes the site down (2026-12-01, 16:52 UTC: a setting was
# saved 9 seconds before a deploy, #75). scripts/deploy.mjs waits 5 minutes
# after a setting change; this is the other half.
if ($SkipDeployCheck) {
    Write-Warning 'Not checking whether a deploy is under way (-SkipDeployCheck). If one is, saving the setting cuts it off, and the site is down until it is deployed again.'
} else {
    $tokenOut = Invoke-Az @('account', 'get-access-token', '--resource', 'https://appservice.azure.com',
                            '--query', 'accessToken', '-o', 'tsv') $null
    $kuduToken = $tokenOut -split "\r?\n" | Where-Object { $_ -match '^[A-Za-z0-9._-]{100,}$' } | Select-Object -Last 1
    $tokenOut = $null
    try {
        $deploys = Invoke-RestMethod -Uri 'https://snapandlog.scm.azurewebsites.net/api/deployments' `
            -Headers @{ Authorization = "Bearer $kuduToken" } -TimeoutSec 30
    } catch {
        throw 'Could not ask Kudu whether a deploy is under way. Nothing was changed. In an emergency, run again with -SkipDeployCheck.'
    } finally {
        $kuduToken = $null
    }
    # PowerShell 7 turns Kudu's times into DateTime values; 5.1 leaves them as text.
    function ConvertTo-Utc($when) {
        if ($when -is [DateTime]) { return $when.ToUniversalTime() }
        return [DateTimeOffset]::Parse([string]$when, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
    }
    $now = [DateTime]::UtcNow
    foreach ($d in @($deploys)) {
        $received = ConvertTo-Utc $d.received_time
        if (-not $d.complete -and ($now - $received).TotalMinutes -lt 30) {
            throw "A deploy received at $($received.ToString('u')) is still running, and saving a setting now would cut it off. Nothing was changed. Try again when it has finished."
        }
        if ($d.complete -and $d.end_time) {
            $ended = ConvertTo-Utc $d.end_time
            if (($now - $ended).TotalMinutes -lt 2) {
                throw "A deploy finished at $($ended.ToString('u')) and the app is restarting. Nothing was changed. Try again in two minutes."
            }
        }
    }
}

# --- 2. Save it as the app setting -----------------------------------------
if ($alreadySaved) {
    Write-Warning "Azure already holds this key, so nothing was saved and this run did not restart the app. This script did not check that the running app uses it: if an earlier run ended in an error, look at the app's log. If the key was saved in the last 5 minutes, do not deploy until they have passed."
    return
}

# az reads the setting from a file ("@path"), so the key is never an argument
# of any process.
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("snapandlog-key-" + [guid]::NewGuid().ToString('N') + '.json')
try {
    [System.IO.File]::WriteAllText($tmp, '{}', [System.Text.UTF8Encoding]::new($false))
    icacls $tmp /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
    $json = @{ FDC_API_KEY = $key } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))

    Write-Host "Saving the setting on $app (this restarts the app)..."
    # --output none: without it az prints every setting's value, this one included.
    Invoke-Az @('webapp', 'config', 'appsettings', 'set', '-g', $group, '-n', $app,
                '--settings', "@$tmp", '--output', 'none') $key | Out-Null
} finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Force }
}

# --- 3. Read it back -------------------------------------------------------
# The key is the secret here too, so an error from az is printed with the key
# blanked out. A setting that holds the key and nothing else so reads back as
# the blank alone.
$live = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                     '--query', "[?name=='FDC_API_KEY'].value | [0]", '-o', 'tsv') $key).Trim()
if (-not [string]::Equals($live, '[the key]', [StringComparison]::Ordinal)) {
    throw 'The setting on Azure does not match the key that was typed. Check it in the Azure portal.'
}
Write-Host '  Azure now holds the key.'

# --- 4. Wait for the restarted app -----------------------------------------
Write-Host 'Waiting for the restarted app to answer...'
$restarted = Wait-Restart $site $oldProcess
if (-not $restarted) {
    throw "The key was saved and read back, but 6 minutes passed without three answers in a row from a restarted app at $site. Look at the app's log before doing anything else."
}

Write-Host ''
if (-not $oldProcess) {
    Write-Warning "The key is saved, but this script could not tell whether the process that answers is the restarted app: none was named before the save. Wait 5 minutes before any deploy."
} else {
    Write-Host 'Done. The restarted app is answering, and barcodes Open Food Facts does not know are now looked up at USDA.'
}
