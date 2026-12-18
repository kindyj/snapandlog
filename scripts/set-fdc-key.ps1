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
#   3. Reads the setting back and compares it with what was typed, without
#      printing either.
#   4. Waits until the site answers again.
#
# Do NOT deploy until this script says the site is answering. A deploy sent
# while the app is restarting is cut off mid-build and takes the site down
# (see "Never change an app setting and deploy back to back" in docs/deploy.md).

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
function Invoke-Az([string[]]$azArgs, [string]$secret) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'   # az writes warnings to stderr
    try {
        $out = (& $azPython -IBm azure.cli @azArgs 2>&1 | Out-String)
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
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

# --- 4. Wait for the site --------------------------------------------------
Write-Host 'Waiting for the site to come back...'
Start-Sleep -Seconds 20   # give the restart time to begin
$deadline = (Get-Date).AddMinutes(6)
$up = $false
while ((Get-Date) -lt $deadline) {
    try {
        $r = Invoke-WebRequest -Uri $site -UseBasicParsing -TimeoutSec 20
        if ($r.StatusCode -eq 200) { $up = $true; break }
    } catch { }
    Start-Sleep -Seconds 10
}
if (-not $up) {
    throw "The key was saved, but $site has not answered 200 in 6 minutes. Look at the app's log before doing anything else."
}

Write-Host ''
Write-Host 'Done. The site is answering, and barcodes Open Food Facts does not know are now looked up at USDA.'
