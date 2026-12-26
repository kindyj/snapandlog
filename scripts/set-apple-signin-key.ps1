# Puts a Sign in with Apple key into the live app's settings on Azure
# (APPLE_SIGNIN_KEY, APPLE_SIGNIN_KEY_ID and APPLE_TEAM_ID on web app
# "snapandlog", resource group "calorie-tracker"). With them set, the app gets
# a token from Apple at each Sign in with Apple, and tells Apple when an account
# is deleted by revoking it (kindyj/snapandlog#93; "Telling Apple when an
# account is deleted" in docs/accounts-and-sign-in.md). Without them, Sign in
# with Apple works and Apple is told nothing.
#
# Make the key at developer.apple.com: Certificates, Identifiers & Profiles,
# Keys, a new key with "Sign in with Apple" on, configured for the app's primary
# App ID (com.snapandlog.app). Download the .p8 file, which Apple gives once
# only, and note the Key ID. The Team ID is under Membership details at
# developer.apple.com/account. Neither id is a secret; the file is.
#
# Run it yourself in a PowerShell window, from anywhere:
#     <this repository>\scripts\set-apple-signin-key.ps1 -KeyFile $HOME\Downloads\AuthKey_ABC123DEFG.p8 -KeyId ABC123DEFG -TeamId DEF123GHIJ
#
# If the key must change at once (a leaked key) while Kudu cannot be reached,
# add -SkipDeployCheck: it skips the check that no deploy is under way, and
# says so.
#
# Only the file's path is on the command line. The key is never printed, and
# reaches `az` through a file that only this Windows account can read, deleted
# before the script ends. The .p8 file is refused when git says its folder is
# inside a git repository, or cannot say. It is left where it is, since Apple
# will not give it again: move it to a password manager, then delete it.
#
# What it does, in order:
#   1. Asks Apple whether it takes the key (scripts/check-apple-signin-key.mjs).
#      A key Apple refuses is never uploaded. When Apple cannot be asked, or
#      answers something else, it warns and goes on: with a wrong key sign-in
#      works as before, and only telling Apple fails. Then refuses if a deploy
#      is running or finished in the last 2 minutes.
#   2. Saves the three settings together. This restarts the app (about a minute).
#      When Azure already holds all three, nothing is saved: the script says so
#      and ends here, after the deploy check.
#   3. Reads the key back and compares it with the file's, without printing
#      either.
#   4. Waits, up to 6 minutes, for a process other than the one that answered before
#      the save. If no process was named
#      before the save and the wait succeeds, says that it cannot tell.
#
# Do NOT deploy for 5 minutes after this script ends. A deploy sent while the
# app is restarting is cut off mid-build and takes the site down (see "Never
# change an app setting and deploy back to back" in docs/deploy.md).

param(
    # The .p8 file from Apple, kept outside every git repository.
    [Parameter(Mandatory)][string]$KeyFile,
    # The key's own id, 10 characters, on its page at developer.apple.com.
    [Parameter(Mandatory)][string]$KeyId,
    # The developer team's id, 10 characters.
    [Parameter(Mandatory)][string]$TeamId,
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

# --- What was given ----------------------------------------------------------
if ($KeyId -cnotmatch '^[A-Z0-9]{10}$') { throw 'A Key ID is 10 capital letters and digits. Nothing was changed.' }
if ($TeamId -cnotmatch '^[A-Z0-9]{10}$') { throw 'A Team ID is 10 capital letters and digits. Nothing was changed.' }
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { throw 'node is not on PATH, so the key cannot be checked. Nothing was changed.' }
$git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $git) { throw 'git is not on PATH, so the script cannot check that the key file is outside every git repository. Nothing was changed.' }
$keyPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($KeyFile)
if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) { throw "There is no key file at $keyPath. Nothing was changed." }
# git writes "not a git repository" to stderr, which Windows PowerShell 5.1
# would make an error that ends the script under 'Stop'.
$old = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$oldLang = $env:LC_ALL
$env:LC_ALL = 'C'   # git's own words, untranslated
try {
    $said = (& $git.Source -C (Split-Path -Parent $keyPath) rev-parse --is-inside-work-tree 2>&1 | ForEach-Object { "$_" } | Out-String).Trim()
    $code = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $old
    $env:LC_ALL = $oldLang
}
if ($code -eq 0) { throw "The key file $keyPath is inside a git repository, where git could pick it up. Move it outside, then run again. Nothing was changed." }
if ($said -notmatch 'not a git repository') { throw "git could not say whether the key file $keyPath is inside a git repository, so it is refused. Move it, then run again. Nothing was changed." }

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

# The bundle id the live app checks sign-ins for: the key must belong to it.
$clientId = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                         '--query', "[?name=='APPLE_CLIENT_ID'].value | [0]", '-o', 'tsv') $null).Trim()
if ($clientId -notmatch '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$') { throw 'APPLE_CLIENT_ID is not set on the live app, so Sign in with Apple is off and there is nothing to tell Apple. Nothing was changed.' }

# --- 1. Does Apple take it? ----------------------------------------------------
Write-Host 'Asking Apple whether it takes the key...'
$said = (& $node.Source (Join-Path $PSScriptRoot 'check-apple-signin-key.mjs') $keyPath $KeyId $TeamId $clientId | Out-String).Trim()
if ($LASTEXITCODE -eq 0) { Write-Host "  $said" }
elseif ($LASTEXITCODE -eq 2) { Write-Warning "$said Saving it all the same: the app's log says 'No refresh token from Apple' at a Sign in with Apple if it is wrong." }
else { throw "$said Nothing was changed." }
# As the setting keeps it: the file without its BEGIN and END lines, on one line.
$key = ([System.IO.File]::ReadAllText($keyPath) -replace '-----(BEGIN|END) PRIVATE KEY-----', '') -replace '\s', ''

# --- Is it saved already? ----------------------------------------------------
# Azure documents a restart when a setting is added, removed or edited, and says
# nothing of a save that changes nothing, so step 4 could wait for a restart
# that never comes. Such a save is not made.
# All three must match. The key is compared as step 3 compares it. A failed read
# ends with a message that carries none of az's output.
function Get-Setting([string]$name, [string]$secret) {
    return (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                        '--query', "[?name=='$name'].value | [0]", '-o', 'tsv') $secret `
                      "Could not read the setting $name from Azure. Nothing was changed.").Trim()
}
$alreadySaved = [string]::Equals((Get-Setting 'APPLE_SIGNIN_KEY' $key), '[the key]', [StringComparison]::Ordinal) -and
    [string]::Equals((Get-Setting 'APPLE_SIGNIN_KEY_ID' $null), $KeyId, [StringComparison]::Ordinal) -and
    [string]::Equals((Get-Setting 'APPLE_TEAM_ID' $null), $TeamId, [StringComparison]::Ordinal)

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

# --- 2. Save the settings --------------------------------------------------
if ($alreadySaved) {
    Write-Warning "Azure already holds this key and these ids, so nothing was saved and this run did not restart the app. This script did not check that the running app uses them: if an earlier run ended in an error, look at the app's log. If they were saved in the last 5 minutes, do not deploy until they have passed."
    Write-Host "The key file is still at $keyPath. Apple will not give it again: keep it in a password manager, then delete the file."
    return
}

# az reads the settings from a file ("@path"), so the key is never an argument
# of any process.
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("snapandlog-key-" + [guid]::NewGuid().ToString('N') + '.json')
try {
    [System.IO.File]::WriteAllText($tmp, '{}', [System.Text.UTF8Encoding]::new($false))
    icacls $tmp /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
    $json = @{ APPLE_SIGNIN_KEY = $key; APPLE_SIGNIN_KEY_ID = $KeyId; APPLE_TEAM_ID = $TeamId } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))

    Write-Host "Saving the settings on $app (this restarts the app)..."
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
                     '--query', "[?name=='APPLE_SIGNIN_KEY'].value | [0]", '-o', 'tsv') $key).Trim()
if (-not [string]::Equals($live, '[the key]', [StringComparison]::Ordinal)) {
    throw 'The setting on Azure does not match the key in the file. Check it in the Azure portal.'
}
$live = $null
Write-Host '  Azure now holds the key.'

# --- 4. Wait for the restarted app -----------------------------------------
Write-Host 'Waiting for the restarted app to answer...'
$restarted = Wait-Restart $site $oldProcess
if (-not $restarted) {
    throw "The key was saved and read back, but 6 minutes passed without three answers in a row from a restarted app at $site. Look at the app's log before doing anything else."
}

Write-Host ''
if (-not $oldProcess) {
    Write-Warning "The settings are saved, but this script could not tell whether the process that answers is the restarted app: none was named before the save. Wait 5 minutes before any deploy."
} else {
    Write-Host 'Done. The settings are saved and the restarted app is answering.'
}
Write-Host "If the code running now has this feature, the app's log says at its last start: Apple is told when an account with Sign in with Apple is deleted."
Write-Warning 'Never change an app setting and deploy back to back: do not deploy for the next 5 minutes.'
Write-Host "The key file is still at $keyPath. Apple will not give it again: keep it in a password manager, then delete the file."
