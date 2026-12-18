# Puts the origin check in place (issue #367): a secret that this site's own Cloudflare zone adds
# to every request as the header X-Origin-Auth, and the app setting ORIGIN_SECRET on web app
# "snapandlog", resource group "calorie-tracker", holding the same secret. With the setting made,
# the app refuses (403) every request that does not carry it. See "The origin check" in
# docs/hosting.md.
#
# Run it yourself in a PowerShell window, from anywhere:
#     <this repository>\scripts\set-origin-secret.ps1           the first time, or to carry on
#     <this repository>\scripts\set-origin-secret.ps1 -Rotate   a new secret for the old one
#     <this repository>\scripts\set-origin-secret.ps1 -Remove   the way back: the check off
#
# NOTHING IS REFUSED UNTIL THE RULE IS PROVED. Each change first saves ORIGIN_CHECK=report beside
# ORIGIN_SECRET: the app then refuses nobody, and https://snapandlog.com/api/version says which of
# ORIGIN_SECRET's values the request carried ("origin": 1 or 2, 0 for none). Only once the app's new
# process has said so three times in a row does the script delete ORIGIN_CHECK, and the check
# starts refusing. That proves, with nobody refused, that the rule is deployed with the right value
# and that the header reaches the app through Azure's front end.
#
# Every wait tells the app's processes apart by the random id each one names in /api/version (and
# in its 403), so an answer from the process that was running before a settings change is never
# taken for the new one's.
#
# The secret is 32 random bytes from Windows' cryptographic generator, written as base64url: 43
# letters, digits, - and _, safe in a header. It is never printed, never on a command line and
# never in shell history. It goes to the clipboard for pasting into Cloudflare, marked so that
# Windows keeps it out of the clipboard history and the cloud clipboard, and the clipboard is
# cleared when you press Enter, or stop with Ctrl+C. Closing the window instead leaves it there
# until you copy something else. It reaches az through a file in %TEMP% that only this Windows
# account can read, deleted as soon as az is done with it, on an error or Ctrl+C too. Closing the
# window while az runs can leave it there (snapandlog-origin-*.json): delete it then.
#
# What it does, with no switch, the first time:
#   1. Checks you are signed in to Azure, that ORIGIN_SECRET is not set yet, and that the site
#      answers and runs code that can report (its /api/version names a process).
#   2. Makes the secret, puts it on the clipboard, and says exactly what to make in Cloudflare.
#      Waits for Enter, then clears the clipboard.
#   3. Saves ORIGIN_SECRET and ORIGIN_CHECK=report in one write (one restart).
#   4. Waits for the new process to say "origin": 1 three times in a row. If it does not, it says
#      what that means and offers to copy the same secret again and check again, to take the
#      check off (as -Remove), or to stop with the site reporting. Reporting refuses nobody, but
#      while requests come without the value the app counts them all by the Cloudflare server
#      they came through, so visitors share every per-visitor limit: stop like that only if the
#      rule will be fixed in the same sitting. Run with no switch again to carry on with the same
#      secret: it is read from Azure, never shown.
#   5. Deletes ORIGIN_CHECK (a second restart) and waits for the new process to answer 200 three
#      times in a row, a process still reporting not counted. If a new process refuses instead, it
#      puts ORIGIN_CHECK=report back at once, without waiting for you.
#
# -Rotate: saves the old and the new secret side by side with ORIGIN_CHECK=report, has you change
# the rule's value to the new one, waits for "origin": 2 (the new value), saves the new one alone
# (still reporting) and waits for "origin": 1, then deletes ORIGIN_CHECK as in step 5. Nobody is
# refused until that last step. Stopped anywhere, run -Rotate again: it carries on from where the
# settings are, whether the site answers 200 or 403.
#
# -Remove: deletes ORIGIN_SECRET and ORIGIN_CHECK, so the app checks nothing, as before #367.
# Leave the Cloudflare rule in place: the app ignores the header without the setting.
#
# If Kudu cannot be reached, -SkipDeployCheck skips the check that no deploy is under way, and
# says so.
#
# Do NOT deploy for 5 minutes after this script ends. A setting change restarts the app and Kudu,
# and a deploy sent meanwhile is cut off mid-build and takes the site down (see "Never change an
# app setting and deploy back to back" in docs/deploy.md).

param(
    # A new secret for the old one, with no moment when the site refuses visitors.
    [switch]$Rotate,
    # Takes ORIGIN_SECRET and ORIGIN_CHECK off: the way back if the site refuses real visitors.
    [switch]$Remove,
    # Skips the check that no deploy is under way. Only while Kudu cannot be reached.
    [switch]$SkipDeployCheck
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if ($Rotate -and $Remove) { throw 'Give -Rotate or -Remove, not both. Nothing was changed.' }

$group = 'calorie-tracker'
$app = 'snapandlog'
$secretName = 'ORIGIN_SECRET'
$checkName = 'ORIGIN_CHECK'
$header = 'X-Origin-Auth'      # ORIGIN_HEADER in server/origin.js
$processHeader = 'X-Process'   # PROCESS_HEADER in server/origin.js
$scm = 'https://snapandlog.scm.azurewebsites.net'
# The app's own azurewebsites.net address answers 403 to everyone but Cloudflare, so the checks
# go through the public address, as a visitor's request does.
$siteName = 'snapandlog.com'
$versionUrl = "https://$siteName/api/version"
$hidden = '[the secret]'
# What server/origin.js accepts as one value: visible ASCII, no comma, at least 32 characters.
$valueShape = '^[\x21-\x2b\x2d-\x7e]{32,}$'
# How long the waits last. A settings write has restarted the app in about 75 to 125 seconds
# (docs/hosting.md and docs/history/deploy.md).
$pollSeconds = 5
$restartMinutes = 6   # for a new process to answer after a settings write
$steadyMinutes = 1    # then for it to answer as wanted three times in a row
$proofMinutes = 2     # or, when the rule's value is awaited, for that
$inARow = 3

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

# One HTTP client for every check of the site. Unlike Invoke-WebRequest it raises no error on a
# 403, and reads status, body and headers alike in Windows PowerShell 5.1 and PowerShell 7. It
# sends no User-Agent of its own, and Cloudflare's Browser Integrity Check (on by default)
# challenges a request without one, so it is given one shaped like Invoke-WebRequest's, which the
# other set-*.ps1 scripts send to the same site.
function New-SiteClient {
    Add-Type -AssemblyName System.Net.Http
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromSeconds(20)
    $client.DefaultRequestHeaders.Add('Cache-Control', 'no-cache')
    $client.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT; snapandlog set-origin-secret) PowerShell/$($PSVersionTable.PSVersion)")
    return $client
}
$http = New-SiteClient

# Runs az and returns what it wrote to stdout, with every secret given blanked out, so that
# nothing az says, an error included, can put one on screen. Its stderr (warnings) is shown only
# in a failure's message, never mixed into a value read.
function Invoke-Az([string[]]$azArgs, [string[]]$secrets) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'   # az writes warnings to stderr
    try {
        $all = @(& $azPython -IBm azure.cli @azArgs 2>&1)
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
    }
    $out = (@($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) | Out-String)
    $err = (@($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n")
    $all = $null
    foreach ($s in $secrets) { if ($s) { $out = $out.Replace($s, $hidden); $err = $err.Replace($s, $hidden) } }
    if ($code -ne 0) { throw "az $($azArgs[0..2] -join ' ') failed:`n$err`n$out" }
    return $out
}

# A token for Kudu, the app's build and file service (a different host from the site).
function Get-KuduToken {
    $tokenOut = Invoke-Az @('account', 'get-access-token', '--resource', 'https://appservice.azure.com',
                            '--query', 'accessToken', '-o', 'tsv') $null
    return ($tokenOut -split "\r?\n" | Where-Object { $_ -match '^[A-Za-z0-9._-]{100,}$' } | Select-Object -Last 1)
}

# PowerShell 7 turns Kudu's times into DateTime values; 5.1 leaves them as text.
function ConvertTo-Utc($when) {
    if ($when -is [DateTime]) { return $when.ToUniversalTime() }
    return [DateTimeOffset]::Parse([string]$when, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
}

# Saving a setting restarts Kudu, the build service, and a build running then is cut off and
# takes the site down (2026-12-01, 16:52 UTC: a setting was saved 9 seconds before a deploy, #75).
# scripts/deploy.mjs waits 5 minutes after a setting change; this is the other half.
function Assert-NoDeploy {
    if ($SkipDeployCheck) {
        Write-Warning 'Not checking whether a deploy is under way (-SkipDeployCheck). If one is, saving the setting cuts it off, and the site is down until it is deployed again.'
        return
    }
    $kuduToken = Get-KuduToken
    try {
        $deploys = Invoke-RestMethod -Uri "$scm/api/deployments" -Headers @{ Authorization = "Bearer $kuduToken" } -TimeoutSec 30
    } catch {
        throw 'Could not ask Kudu whether a deploy is under way. Nothing more was changed. If Kudu cannot be reached, run again with -SkipDeployCheck.'
    } finally {
        $kuduToken = $null
    }
    $now = [DateTime]::UtcNow
    foreach ($d in @($deploys)) {
        $received = ConvertTo-Utc $d.received_time
        if (-not $d.complete -and ($now - $received).TotalMinutes -lt 30) {
            throw "A deploy received at $($received.ToString('u')) is still running, and saving a setting now would cut it off. Nothing more was changed. Try again when it has finished."
        }
        if ($d.complete -and $d.end_time) {
            $ended = ConvertTo-Utc $d.end_time
            if (($now - $ended).TotalMinutes -lt 2) {
                throw "A deploy finished at $($ended.ToString('u')) and the app is restarting. Nothing more was changed. Try again in two minutes."
            }
        }
    }
}

# One ask of /api/version through Cloudflare. Ours is true only for an answer from the app itself:
# a 200 that names its process, or the origin check's own 403 (the body "Forbidden" and the
# process in X-Process), never Cloudflare's or Azure's error pages. Origin is the "origin" field,
# there only while ORIGIN_CHECK=report.
function Read-Site {
    $seen = [pscustomobject]@{ Status = 0; Ours = $false; Process = $null; Origin = $null }
    try {
        $response = $http.GetAsync($versionUrl).GetAwaiter().GetResult()
        $seen.Status = [int]$response.StatusCode
        $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if ($seen.Status -eq 200) {
            $json = $body | ConvertFrom-Json
            if ([string]$json.process -match '^[0-9a-f]{16}$') {
                $seen.Ours = $true
                $seen.Process = [string]$json.process
                if ($json.PSObject.Properties['origin']) { $seen.Origin = [int]$json.origin }
            }
        } elseif ($seen.Status -eq 403 -and $body -ceq "Forbidden`n") {
            $named = $null
            if ($response.Headers.TryGetValues($processHeader, [ref]$named)) {
                $named = @($named)[0]
                if ($named -match '^[0-9a-f]{16}$') { $seen.Ours = $true; $seen.Process = $named }
            }
        }
    } catch {
        # No answer, or one that is not JSON: not the app's.
    }
    return $seen
}

# Every process of the app this run has had an answer from. After a settings write, all of them
# are old: during a restart more than one may still answer for a while.
$processesSeen = @{}

# Read-Site, noting the process that answered.
function Read-App {
    $seen = Read-Site
    if ($seen.Ours) { $processesSeen[$seen.Process] = $true }
    return $seen
}

# The processes seen so far, to pass to Watch-Site as the old ones just before a settings write.
function Get-SeenProcesses { return @($processesSeen.Keys) }

# What an answer that is not the app's was, for a message.
function Format-Answer($seen) {
    if ($seen.Ours) { return "$($seen.Status) from the app" }
    if ($seen.Status -eq 0) { return 'no answer' }
    if ($seen.Status -eq 403) { return "a 403 that is not the app's: Cloudflare or Azure refused this script's request" }
    if ($seen.Status -eq 200) { return 'a 200 that names no process (code from before this check could report)' }
    return "HTTP $($seen.Status), not from the app"
}

# Just before a settings write: the processes to count as old after it, the one answering now
# among them (asked up to three times).
function Get-OldProcesses {
    for ($i = 0; $i -lt 3; $i++) {
        $seen = Read-App
        if ($seen.Ours) { return , (Get-SeenProcesses) }
        if ($i -lt 2) { Start-Sleep -Seconds $pollSeconds }
    }
    Write-Warning "The app is not answering ($(Format-Answer $seen)), so the first process to answer after the change that this run has not seen before is taken as the new one."
    return , (Get-SeenProcesses)
}

# Asks the site until a process not in $old (the ones that answered before a settings write) has
# answered as wanted $inARow times in a row: 200, and with $want an "origin" equal to it. Answers
# from an old process are not counted; anything else from Cloudflare or Azure breaks the run.
# Result: 'ok'; 'refused' (a new process answered with the check's own 403, or, with
# -AnyRefusal, two 403s in a row came that are not the app's: for when the old process refused
# nobody, in case Cloudflare ever puts its own page in place of the app's); 'no-new-process' (none
# within $newWithin minutes); or 'not-done' (a new process answered, but not as wanted within
# $within minutes of its first answer). With -Enforced, a process that answers with "origin" is
# still reporting and is passed over like an old one: only a process with the check on counts.
function Watch-Site([string[]]$old, $want, [double]$newWithin, [double]$within, [switch]$AnyRefusal, [switch]$Enforced) {
    $old = @($old | Where-Object { $_ })
    $start = Get-Date
    $firstAt = $null
    $newId = $null
    $run = 0
    $foreign = 0
    $origin = $null
    $note = 'no answer yet'
    while ($true) {
        $now = Get-Date
        $minutes = $null
        if ($null -eq $firstAt) {
            if (($now - $start).TotalMinutes -ge $newWithin) { $result = 'no-new-process'; $minutes = $newWithin }
        } elseif (($now - $firstAt).TotalMinutes -ge $within) {
            $result = 'not-done'; $minutes = $within
        }
        if ($null -ne $minutes) {
            return [pscustomobject]@{ Result = $result; Process = $newId; Origin = $origin; Note = $note; Minutes = $minutes }
        }
        $seen = Read-App
        $foreign = if (-not $seen.Ours -and $seen.Status -eq 403) { $foreign + 1 } else { 0 }
        if ($AnyRefusal -and $foreign -ge 2) {
            return [pscustomobject]@{ Result = 'refused'; Process = $null; Origin = $null; Note = Format-Answer $seen; Minutes = 0 }
        }
        if (-not $seen.Ours) {
            $run = 0
            $note = Format-Answer $seen
        } elseif ($old -contains $seen.Process) {
            $note = 'the process from before the change'
        } elseif ($Enforced -and $null -ne $seen.Origin) {
            $note = "a process still reporting ($checkName=report in effect)"
        } else {
            if ($null -eq $firstAt) {
                $firstAt = $now
                $newId = $seen.Process
                if ($old.Count) { Write-Host '  A new process answers: the app has restarted.' }
            }
            if ($seen.Status -eq 403) {
                return [pscustomobject]@{ Result = 'refused'; Process = $seen.Process; Origin = $null; Note = "the app's own 403"; Minutes = 0 }
            }
            $origin = $seen.Origin
            $note = "200 from the app$(if ($null -ne $seen.Origin) { ", origin $($seen.Origin)" })"
            if ($null -eq $want -or $seen.Origin -eq $want) {
                $run += 1
                if ($run -ge $inARow) {
                    return [pscustomobject]@{ Result = 'ok'; Process = $seen.Process; Origin = $origin; Note = $note; Minutes = 0 }
                }
            } else {
                $run = 0
            }
        }
        Start-Sleep -Seconds $pollSeconds
    }
}

# Which of ORIGIN_SECRET and ORIGIN_CHECK are set. Asks for names only, never a value.
function Get-SetNames {
    $names = Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                         '--query', "[?name=='$secretName' || name=='$checkName'].name", '-o', 'tsv') $null
    $list = @($names -split "\r?\n" | ForEach-Object { $_.Trim() })
    return @{ $secretName = ($list -contains $secretName); $checkName = ($list -contains $checkName) }
}

# The values ORIGIN_SECRET holds now, never printed. Any failure says only that it failed.
function Get-SecretValues {
    try {
        $raw = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                            '--query', "[?name=='$secretName'].value | [0]", '-o', 'tsv') $null).Trim()
    } catch {
        throw "Could not read $secretName from Azure. Nothing was changed."
    }
    $values = @($raw -split ',' | ForEach-Object { $_.Trim() })
    $raw = $null
    if ($values.Count -lt 1 -or $values.Count -gt 2 -or @($values | Where-Object { $_ -notmatch $valueShape }).Count) {
        throw "$secretName on Azure is not one or two values the server accepts. Run with -Remove, then without a switch, to start again. Nothing was changed."
    }
    return , $values
}

# Is ORIGIN_CHECK exactly report? (It is no secret, but it is not printed either.)
function Test-CheckIsReport {
    $value = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                          '--query', "[?name=='$checkName'].value | [0]", '-o', 'tsv') $null).Trim()
    return ($value -ceq 'report')
}

# Saves the settings in $set (name to value) in one write, or deletes the names in $delete in one
# write; either restarts the app once. az reads the values from a file ("@path"), so no secret is
# ever an argument of any process. Then reads them back, every secret blanked. -Urgent skips the
# check for a deploy, when every visitor is being refused and putting things back cannot wait.
function Save-Settings([hashtable]$set, [string[]]$delete, [string[]]$secrets, [switch]$Urgent) {
    if ($Urgent) { Write-Host '  (Not checking for a deploy under way: this cannot wait.)' } else { Assert-NoDeploy }
    if ($delete) {
        Write-Host "Deleting $($delete -join ' and ') on $app (this restarts the app)..."
        # --output none: without it az prints every setting's value.
        Invoke-Az (@('webapp', 'config', 'appsettings', 'delete', '-g', $group, '-n', $app, '--setting-names') + $delete + @('--output', 'none')) $secrets | Out-Null
        $left = Get-SetNames
        foreach ($name in $delete) { if ($left[$name]) { throw "$name is still there after deleting it. Check it in the Azure portal." } }
        Write-Host "  Deleted."
        return
    }
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("snapandlog-origin-" + [guid]::NewGuid().ToString('N') + '.json')
    try {
        [System.IO.File]::WriteAllText($tmp, '{}', [System.Text.UTF8Encoding]::new($false))
        icacls $tmp /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
        $json = $set | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))
        $json = $null
        Write-Host "Saving $(@($set.Keys | Sort-Object -Descending) -join ' and ') on $app in one write (this restarts the app)..."
        # --output none: without it az prints every setting's value, these included.
        Invoke-Az @('webapp', 'config', 'appsettings', 'set', '-g', $group, '-n', $app,
                    '--settings', "@$tmp", '--output', 'none') $secrets | Out-Null
    } finally {
        if (Test-Path $tmp) { Remove-Item $tmp -Force }
    }
    if ($set.ContainsKey($secretName)) {
        # Read back with every secret blanked out, so a setting that holds exactly these values, in
        # this order, reads as the blanks alone.
        $live = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                             '--query', "[?name=='$secretName'].value | [0]", '-o', 'tsv') $secrets).Trim()
        $expected = (@($set[$secretName] -split ',' | ForEach-Object { $hidden }) -join ',')
        if (-not [string]::Equals($live, $expected, [StringComparison]::Ordinal)) {
            throw "$secretName on Azure does not hold what was saved. Check it in the Azure portal; if the site refuses visitors, run this script with -Remove."
        }
        $live = $null
    }
    if ($set.ContainsKey($checkName) -and -not (Test-CheckIsReport)) {
        throw "$checkName on Azure does not hold report after saving it. Check it in the Azure portal; if the site refuses visitors, run this script with -Remove."
    }
    Write-Host '  Saved, and read back.'
}

# Puts text on the clipboard for one paste, kept out of Windows' clipboard history and the cloud
# clipboard (the formats on Microsoft's "Clipboard Formats" page, Cloud Clipboard and Clipboard
# History Formats). The data is copied in at once, so pasting works while the script waits.
function Set-SecretClipboard([string]$text) {
    if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
        throw 'The clipboard can only be used from a PowerShell window started without -MTA.'
    }
    Add-Type -AssemblyName System.Windows.Forms
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $text)
    foreach ($format in 'ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
        $data.SetData($format, [System.IO.MemoryStream]::new([BitConverter]::GetBytes([int]0)))
    }
    # Copied in now (true), so pasting works while this window waits at the prompt; tried up to 5
    # times, 200 ms apart, in case another program has the clipboard open.
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 200)
}

# Empties the clipboard if it still holds the secret (and leaves anything copied since alone).
function Clear-SecretClipboard([string]$text) {
    try {
        if ([System.Windows.Forms.Clipboard]::ContainsText() -and [System.Windows.Forms.Clipboard]::GetText() -ceq $text) {
            [System.Windows.Forms.Clipboard]::Clear()
        }
        Write-Host '  The clipboard no longer holds the secret.'
    } catch {
        Write-Warning 'Could not clear the clipboard. Copy something else (any word) now, so the secret is not left there.'
    }
}

# 32 bytes from the system's cryptographic generator, as base64url: 43 characters.
function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# Shows Josh what to do in Cloudflare with the secret on the clipboard, and waits for Enter. The
# clipboard is cleared on the way out, by Enter or by Ctrl+C; closing the window skips that.
function Request-CloudflareRule([string]$secret, [bool]$edit) {
    $copied = $false
    try {
        Set-SecretClipboard $secret
        $copied = $true
        Write-Host ''
        Write-Host 'The secret is on the clipboard (it is not shown). In the Cloudflare dashboard (dash.cloudflare.com):'
        Write-Host "  1. Open the $siteName domain, then Rules, Overview."
        if ($edit) {
            Write-Host "  2. Find the Request Header Transform Rule that sets $header, and Edit it."
            Write-Host '  3. In its Value box, select everything there and paste over it (Ctrl+V). Change nothing else.'
            Write-Host '  4. Save, and wait until the rule list shows it as deployed (not a draft).'
        } else {
            Write-Host "     If a Request Header Transform Rule that sets $header is there already (from an earlier"
            Write-Host '     run), Edit it and do only steps 6 and 7 below; do not make a second rule.'
            Write-Host '  2. Create rule, then Request Header Transform Rule.'
            Write-Host "  3. Rule name: Origin secret ($header)"
            Write-Host '  4. Under "When incoming requests match": Custom filter expression, then'
            Write-Host "     Field: Hostname, Operator: equals, Value: $siteName"
            Write-Host "     (the Expression Preview reads: (http.host eq ""$siteName"")). If the builder offers no"
            Write-Host '     Hostname field, choose All incoming requests instead.'
            Write-Host "  5. Under ""Modify request header"": Set static. Header name: $header"
            Write-Host '  6. Value: paste (Ctrl+V). Nothing before or after it, no spaces.'
            Write-Host '  7. Deploy (not Save as Draft), and wait until the rule list shows it as deployed.'
            Write-Host "     No other rule may set or remove ${header}: rules run in order, and a later one would win."
        }
        Write-Host ''
        Write-Host 'To stop here, press Ctrl+C, not the window''s close button: Ctrl+C clears the clipboard'
        Write-Host 'on the way out; closing the window leaves the secret on it until you copy something else.'
        [void](Read-Host 'Press Enter once the rule is deployed')
    } finally {
        if ($copied) { Clear-SecretClipboard $secret }
    }
}

# Says what an unproved rule means, after Watch-Site gave up waiting for $want.
function Show-NotProven($watched, [int]$want) {
    Write-Host ''
    if ($watched.Result -eq 'no-new-process') {
        Write-Warning "No new process of the app has answered in $($watched.Minutes) minutes (last: $($watched.Note))."
    } elseif ($null -eq $watched.Origin) {
        Write-Warning "The app answers without the origin field, so $checkName=report is not in effect in the process that answers."
    } elseif ($watched.Origin -eq 0) {
        Write-Warning "For $($watched.Minutes) minutes the requests that came through Cloudflare reached the app without a value it takes in $header. So one of these: the rule is not deployed (a draft, or still saving); its value is not exactly the secret (something before or after it); its header name is not exactly $header; its filter does not match $siteName; a later rule removes the header; or the header does not reach the app (Azure's front end would have dropped it)."
    } else {
        Write-Warning "For $($watched.Minutes) minutes the requests carried $secretName's value number $($watched.Origin), not number ${want}: the rule still sends the old secret (not saved, or not deployed yet)."
    }
    Write-Host "Nobody is refused meanwhile: $checkName=report is set, so the app serves every request."
    if (-not $watched.Origin) {
        Write-Host 'But a request without the value is counted by the Cloudflare server it came through, which many'
        Write-Host 'visitors share, so until the rule sends it they share every per-visitor limit: wrong passwords,'
        Write-Host 'sign-ups, food lookups, emails. Leave it like that only while you fix the rule.'
    }
}

# Waits for the app to say that requests through Cloudflare carry ORIGIN_SECRET's value number
# $want. $old are the processes from before a settings write, and $restarting says one was just
# made. While it is not proved, offers to copy the same secret again and check again, or to stop
# with the site still reporting. $edit picks the Cloudflare steps for a rule that is surely there.
# Returns the process that proved it.
function Confirm-Rule([string]$secret, [int]$want, [string[]]$old, [bool]$restarting, [bool]$edit) {
    $newWithin = if ($restarting) { $restartMinutes } else { $proofMinutes }
    while ($true) {
        Write-Host "Asking $versionUrl until the app says the requests carry value number $want, $inARow times in a row..."
        $watched = Watch-Site $old $want $newWithin $proofMinutes
        if ($watched.Result -eq 'ok') {
            Write-Host "  Proved: the requests that come through Cloudflare carry it, and the app reads it."
            return $watched.Process
        }
        Show-NotProven $watched $want
        $answer = 'Q'   # after five answers that are none of these, or none at all
        for ($i = 0; $i -lt 5; $i++) {
            $typed = "$(Read-Host 'Type C to copy the secret again and see the Cloudflare steps, R to check again, X to take the check off (as -Remove), or Q to stop here')".Trim().ToUpperInvariant()
            if ($typed -in 'C', 'R', 'X', 'Q') { $answer = $typed; break }
        }
        if ($answer -eq 'X') {
            Remove-Check
            throw "Stopped with the check off. Run this script with no switch to start again, with a new secret, once the rule can be made."
        }
        if ($answer -eq 'Q') {
            throw "Stopped. $secretName and $checkName=report are set, so nobody is refused; but while requests come without the value, visitors share every per-visitor limit (wrong passwords, sign-ups, food lookups, emails). If the rule will not be fixed in this sitting, run this script with -Remove now. Once it is fixed, run this script again with the same switch to carry on with the same secret (it is read from Azure, never shown)."
        }
        if ($answer -eq 'C') { Request-CloudflareRule $secret $edit }
        # The processes from before a write stay old: a restart may still be on its way.
        $newWithin = $proofMinutes
    }
}

# True when the app itself is refusing what Cloudflare sends: every visitor is refused, so a
# setting that puts that right is saved without first asking Kudu about deploys.
function Test-Refusing($seen) { return ($seen.Ours -and $seen.Status -eq 403) }

# The last step: ORIGIN_CHECK comes off and the check refuses requests without the value. If a
# new process refuses what Cloudflare sends, ORIGIN_CHECK=report goes back at once.
function Complete-Check([string[]]$secrets) {
    Write-Host ''
    Write-Host "Last step: $checkName comes off, and from then on a request without the value is refused."
    $old = Get-OldProcesses
    Save-Settings -delete @($checkName) -secrets $secrets
    # The reporting process refuses nobody, so any steady 403 now is the new process refusing. A
    # 200 counts only from a process that is not reporting (the platform may start one more).
    $watched = Watch-Site $old $null $restartMinutes $steadyMinutes -AnyRefusal -Enforced
    if ($watched.Result -eq 'ok') {
        Write-Host '  A new process answers 200 with the check on.'
        return
    }
    if ($watched.Result -eq 'refused') {
        Write-Host ''
        Write-Warning "The site answers $($watched.Note) since the check went on: the new process refuses the requests that come through Cloudflare, so every visitor is refused now. Putting $checkName=report back at once."
        $old = Get-SeenProcesses   # the refusing process among them
        try {
            Save-Settings -set @{ $checkName = 'report' } -secrets $secrets -Urgent
        } catch {
            Write-Warning "Putting $checkName=report back failed ($($_.Exception.Message.Trim())). Trying once more."
            Start-Sleep -Seconds $pollSeconds
            try {
                Save-Settings -set @{ $checkName = 'report' } -secrets $secrets -Urgent
            } catch {
                throw "Every visitor is refused, and putting $checkName=report back failed twice ($($_.Exception.Message.Trim())). Run this script with -Remove now. If that fails too, by hand: az webapp config appsettings delete -g $group -n $app --setting-names $secretName $checkName --output none"
            }
        }
        $back = Watch-Site $old $null $restartMinutes $steadyMinutes
        if ($back.Result -eq 'ok') {
            if (-not $watched.Process) {
                throw "$checkName=report is back, and a new process answers 200: nobody is refused. Since the check went on, the site answered 403 pages that are not the app's, so either the app refused and Cloudflare showed its own page, or Cloudflare or Azure refused this script's requests. Look at https://$siteName in a browser and at the app's log, then run this script again with no switch to check the rule and finish."
            }
            throw "$checkName=report is back, and a new process answers 200: nobody is refused. The rule passed the check a few minutes ago, so it changed in between (edited, turned off, or another rule now removes the header). Look at it in Cloudflare, then run this script again with no switch to check it and finish."
        }
        throw "$checkName=report was saved again, but no new process has answered 200 (after $restartMinutes minutes for it to start, then $steadyMinutes for three 200s; last: $($back.Note)). Run this script with -Remove now, and look at the app's log."
    }
    if ($watched.Result -eq 'no-new-process') {
        throw "$checkName is deleted (read back), but no new process has answered in $restartMinutes minutes (last: $($watched.Note)). Look at the app's log. If https://$siteName says Forbidden, run this script with -Remove."
    }
    throw "$checkName is deleted, and a new process answers, but not 200 three times in a row in $steadyMinutes minute(s) (last: $($watched.Note)). Look at the app's log. If https://$siteName says Forbidden, run this script with -Remove."
}

# -Remove, also offered when the rule cannot be proved: deletes ORIGIN_SECRET and ORIGIN_CHECK in
# one write, so the app checks nothing, and waits for a new process to answer 200.
function Remove-Check {
    $names = Get-SetNames
    $gone = @(@($secretName, $checkName) | Where-Object { $names[$_] })
    if (-not $gone.Count) { Write-Host "Neither $secretName nor $checkName is set; the app checks nothing. Nothing was changed."; return }
    $first = Read-App
    $old = if ($first.Ours) { Get-SeenProcesses } else { Get-OldProcesses }
    Save-Settings -delete $gone -Urgent:(Test-Refusing $first)
    $watched = Watch-Site $old $null $restartMinutes $steadyMinutes
    if ($watched.Result -eq 'no-new-process') {
        throw "$($gone -join ' and ') deleted (read back), but no new process has answered in $restartMinutes minutes (last: $($watched.Note)). Look at the app's log."
    }
    if ($watched.Result -ne 'ok') {
        throw "$($gone -join ' and ') deleted (read back), but the new process did not answer 200 three times in a row (last: $($watched.Note)). Look at the app's log."
    }
    Write-Host ''
    Write-Host "Done. A new process answers 200 with the check off: the app serves every request that reaches it, as before #367."
    Write-Host "Leave the Cloudflare rule that sets $header in place. The app ignores it while $secretName is unset,"
    Write-Host 'and it must be there before the setting is made again (run this script with no switch).'
    Write-Host 'Do not deploy for 5 minutes: the setting change restarted the app and Kudu.'
}

# --- Signed in to Azure? ---------------------------------------------------
Invoke-Az @('account', 'show', '--query', 'name', '-o', 'tsv') $null | Out-Null

if ($Remove) {
    Remove-Check
    return
}

$names = Get-SetNames
$hasSecret = $names[$secretName]
$hasCheck = $names[$checkName]

# --- What state is the site in? ---------------------------------------------
if ($hasCheck -and -not $hasSecret) { throw "$checkName is set without $secretName, which stops the server. Run this script with -Remove. Nothing was changed." }
if ($hasCheck -and -not (Test-CheckIsReport)) { throw "$checkName holds something other than report, which stops the server. Run this script with -Remove. Nothing was changed." }
$now = Read-App
if (-not $now.Ours) {
    if ($now.Status -eq 403) {
        throw "$versionUrl answers $(Format-Answer $now), so the script cannot see the app. Open that address in a browser: if it shows {""commit"":...}, a Cloudflare security setting is challenging the script (the zone's security events in the Cloudflare dashboard say which). Nothing was changed."
    }
    if ($now.Status -eq 200) {
        throw "$versionUrl answers $(Format-Answer $now). The site must run code that names its process (deploy first, and wait 5 minutes) before the check is changed. Nothing was changed."
    }
    throw "$versionUrl answers $(Format-Answer $now): the app is not answering. Try again once https://$siteName loads. Nothing was changed."
}
$values = if ($hasSecret) { Get-SecretValues } else { @() }

if (-not $Rotate) {
    if ($values.Count -eq 2) { throw "$secretName holds two values: a rotation is under way. Run this script with -Rotate to finish it. Nothing was changed." }
    if ($values.Count -eq 1 -and -not $hasCheck) {
        if (Test-Refusing $now) { throw "$secretName is set, the check is on, and the app refuses the requests that come through Cloudflare: every visitor is refused. Run this script with -Remove now. Nothing was changed." }
        throw "$secretName is set and the check is on already. To change the secret, run with -Rotate; to take it off, -Remove. Nothing was changed."
    }
    if ($values.Count -eq 0) {
        # --- First time --------------------------------------------------------
        Assert-NoDeploy   # now as well as before each save, so you are not sent to Cloudflare for nothing
        $secret = New-Secret
        Write-Host 'Step 1 of 3: the Cloudflare rule.'
        Request-CloudflareRule $secret $false
        Write-Host "Step 2 of 3: $secretName with $checkName=report, which refuses nobody, while the rule is proved."
        $oldIds = Get-OldProcesses
        Save-Settings -set @{ $secretName = $secret; $checkName = 'report' } -secrets @($secret)
        Confirm-Rule $secret 1 $oldIds $true $false | Out-Null
    } else {
        # --- Carrying on: one value, still reporting ----------------------------
        Write-Host "$secretName is set with $checkName=report (an earlier run stopped before its last step), so nobody is refused. Carrying on with the same secret."
        $secret = $values[0]
        Confirm-Rule $secret 1 @() $false $false | Out-Null
    }
    Write-Host 'Step 3 of 3: the check is turned on.'
    Complete-Check @($secret)
} else {
    # --- -Rotate -------------------------------------------------------------
    if ($values.Count -eq 0) { throw "$secretName is not set, so there is nothing to rotate. Run without a switch to set it. Nothing was changed." }
    if ($values.Count -eq 1 -and $hasCheck) {
        # The first run, or a rotation, stopped before its last step: finish that first.
        Write-Host "$secretName holds one value with $checkName=report: an earlier run stopped before its last step. Finishing it; run -Rotate again afterwards for a new secret."
        $secret = $values[0]
        Confirm-Rule $secret 1 @() $false $false | Out-Null
        Complete-Check @($secret)
    } else {
        $refusing = Test-Refusing $now
        if ($values.Count -eq 1) {
            if (-not $refusing) { Assert-NoDeploy }
            $old = $values[0]
            $secret = New-Secret
            Write-Host "Step 1 of 4: $secretName takes the old secret and a new one, with $checkName=report, which refuses nobody."
            $oldIds = Get-OldProcesses
            Save-Settings -set @{ $secretName = "$old,$secret"; $checkName = 'report' } -secrets @($old, $secret) -Urgent:$refusing
            $watched = Watch-Site $oldIds $null $restartMinutes $steadyMinutes
            if ($watched.Result -ne 'ok') {
                throw "Both secrets and $checkName=report are saved, but no new process answered 200 three times in a row (last: $($watched.Note)). Nobody should be refused; look at the app's log, then run -Rotate again to carry on."
            }
        } else {
            # A rotation that stopped part-way: the newer value is the second.
            $old = $values[0]
            $secret = $values[1]
            Write-Host "$secretName holds two values: an earlier rotation stopped part-way. Carrying on with the newer one."
            if (-not $hasCheck) {
                Write-Host "Step 1 of 4: $checkName=report first, so nobody is refused while the rule changes."
                $oldIds = Get-OldProcesses
                Save-Settings -set @{ $checkName = 'report' } -secrets @($old, $secret) -Urgent:$refusing
                $watched = Watch-Site $oldIds $null $restartMinutes $steadyMinutes
                if ($watched.Result -ne 'ok') {
                    throw "$checkName=report is saved, but no new process answered 200 three times in a row (last: $($watched.Note)). Look at the app's log, then run -Rotate again to carry on, or -Remove."
                }
            }
        }
        Write-Host 'Step 2 of 4: the Cloudflare rule sends the new secret.'
        $seen = Read-App
        if ($seen.Ours -and $seen.Origin -eq 2) {
            Write-Host '  The rule sends it already.'
        } else {
            Request-CloudflareRule $secret $true
        }
        Confirm-Rule $secret 2 @() $false $true | Out-Null
        Write-Host "Step 3 of 4: $secretName keeps the new secret alone, still reporting."
        $oldIds = Get-OldProcesses
        Save-Settings -set @{ $secretName = $secret } -secrets @($old, $secret)
        $old = $null
        Confirm-Rule $secret 1 $oldIds $true $true | Out-Null
        Write-Host 'Step 4 of 4: the check is turned on again.'
        Complete-Check @($secret)
    }
}
$secret = $null

Write-Host ''
Write-Host "Done. The app now serves only requests that carry the secret in $header, which Cloudflare adds."
Write-Host "Now check by hand, through https://$siteName and nowhere else:"
Write-Host "  1. In a browser, open https://${siteName}: the page loads (not ""Forbidden"")."
Write-Host '  2. Sign in: Today shows, with its meals and their photos; open Weight.'
Write-Host '  3. On the iPhone app, open it and pull Today to refresh.'
Write-Host 'If any of these says Forbidden, run this script with -Remove at once.'
Write-Host 'Do not deploy for 5 minutes: the setting change restarted the app and Kudu.'
