# Puts a Resend API key into the live app's settings on Azure
# (RESEND_API_KEY on web app "snapandlog", resource group "calorie-tracker").
# With it set, the app sends its email through Resend: the link that confirms an
# account's address and the link that resets a forgotten password (issue #5).
# Without it no email is sent, and the screens that need one say so.
#
# Make the key in the Resend dashboard (API Keys, Create API key) with
# "Sending access" only, restricted to the domain mail.snapandlog.com. A
# sending-only key can do nothing but send, which is all the app does.
#
# Run it yourself in a PowerShell window, from anywhere:
#     <this repository>\scripts\set-resend-key.ps1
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
# Where nobody can type at the prompt (an agent running the script for you),
# save the key alone on the first line of a file outside this repository, and
# give its path instead:
#     <this repository>\scripts\set-resend-key.ps1 -KeyFile $HOME\.resend-key.txt
# The key is read from the file's first line, trimmed, and is then checked
# exactly as a typed one. The script refuses the file, before it is read, when
# git says its folder is inside a git repository (any checkout or worktree, of
# this repository or another, or a .git folder), or when it is inside this
# checkout or the main one. It judges where the file really is, with junctions
# and links followed and short (8.3) names, a \\?\ prefix or a subst drive
# undone. When git is not installed or cannot answer, it refuses every key
# file, since nothing then says the file is outside; type the key instead.
# Once the key is saved and read back, and the script ends without an error,
# it deletes the file and says so, also when Azure already held the key; if
# anything fails, the file is left as it is, to run again.
#
# What it does, in order:
#   1. Sends one email with the key, from the app's own address to Resend's
#      test address delivered@resend.dev, which takes it and delivers it
#      nowhere. A sending-only key can be checked no other way. It counts as
#      one of the day's 100 emails on Resend's free plan. A key Resend refuses
#      is never uploaded. Then refuses if a deploy is running or finished in
#      the last 2 minutes.
#   2. Saves it as the app setting. This restarts the app (about a minute).
#      When Azure already holds this very key, nothing is saved: the script
#      says so and ends here, after the deploy check.
#   3. Reads the setting back and compares it with what was typed, without
#      printing either.
#   4. Waits, up to 6 minutes, for a process other than the one that answered before
#      the save, and says whether /api/config then has email on. If no process was
#      named before the save and the wait succeeds, says that it cannot tell.
#
# Do NOT deploy for 5 minutes after this script ends. A deploy sent while the
# app is restarting is cut off mid-build and takes the site down (see "Never
# change an app setting and deploy back to back" in docs/deploy.md).

param(
    # Skips the check that no deploy is under way. Only for an emergency key
    # change while Kudu cannot be reached: a deploy running meanwhile is cut off.
    [switch]$SkipDeployCheck,
    # A file outside this repository whose first line is the key, read instead
    # of asking for it. Deleted once the key is saved; left alone on a failure.
    [string]$KeyFile
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$group = 'calorie-tracker'
$app = 'snapandlog'
# The app's own azurewebsites.net address answers 403 to everyone but
# Cloudflare, so the check goes through the public address.
$site = 'https://snapandlog.com/'
. (Join-Path $PSScriptRoot 'wait-for-restart.ps1')
# The same sender as server/mail.js. Resend sends only from a verified domain,
# and a key restricted to a domain only from that one.
$from = 'Snap and Log <no-reply@mail.snapandlog.com>'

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
if ($KeyFile) {
    # Where a file or folder really is: junctions and links followed, short
    # (8.3) names expanded, a subst drive undone, as Windows itself resolves it.
    if (-not ('SnapAndLog.RealPath' -as [type])) {
        Add-Type -Namespace SnapAndLog -Name RealPath -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle file, System.Text.StringBuilder path, uint size, uint flags);
public static string Of(string name) {
    // No access asked, any sharing, open existing, and a folder allowed.
    using (var handle = CreateFileW(name, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
        if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception();
        var path = new System.Text.StringBuilder(32767);
        uint n = GetFinalPathNameByHandleW(handle, path, (uint)path.Capacity, 0);
        if (n == 0 || n >= path.Capacity) throw new System.ComponentModel.Win32Exception();
        string s = path.ToString();
        if (s.StartsWith(@"\\?\UNC\", StringComparison.Ordinal)) return @"\" + s.Substring(7);
        if (s.StartsWith(@"\\?\", StringComparison.Ordinal)) return s.Substring(4);
        return s;
    }
}
'@
    }
    # Is the path inside one of these folders?
    function Get-Root([string]$path, [string[]]$roots) {
        foreach ($root in $roots) {
            if ($path.StartsWith($root.TrimEnd('\', '/') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $root }
        }
    }
    $keyPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($KeyFile)
    # This checkout, and the main checkout when this is a worktree (worktrees
    # live inside it). Nothing below names what is in the file.
    $roots = @([System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')))
    $common = ''
    try { $common = (& git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir 2>$null | Out-String).Trim() } catch { }
    if ($common) { $roots += [System.IO.Path]::GetFullPath((Join-Path $common '..')) }
    $root = Get-Root $keyPath $roots
    if ($root) { throw "The key file $keyPath is inside the repository at $root, where git could pick it up. Move it outside, then run again. Nothing was changed." }
    if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) { throw "There is no key file at $keyPath. Nothing was changed." }
    # The same, where the file and the checkouts really are.
    try {
        $real = [SnapAndLog.RealPath]::Of($keyPath)
        $realRoots = @($roots | ForEach-Object { [SnapAndLog.RealPath]::Of($_) })
    } catch {
        # A path too long, or a file this account cannot open. Windows' own words name no key.
        $why = $_.Exception.InnerException.Message
        if (-not $why) { $why = $_.Exception.Message }
        throw "The script could not find where the key file $keyPath really is ($why), so it cannot check that the file is outside every git repository. Run it without -KeyFile and type the key at the prompt instead. Nothing was changed."
    }
    $root = Get-Root $real $realRoots
    if ($root) { throw "The key file $keyPath is really $real, inside the repository at $root, where git could pick it up. Move it outside, then run again. Nothing was changed." }
    # Then git itself, which knows every checkout and worktree, of this
    # repository or any other: "true" in a work tree, "false" in a .git folder,
    # and "not a git repository" outside both. When git cannot be asked or
    # answers anything else, the file is refused, since nothing then says it is
    # outside; the key can always be typed at the prompt instead.
    $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $git) { throw "git is not on PATH, so the script cannot check that the key file $keyPath is outside every git repository. Run it without -KeyFile and type the key, or install git. Nothing was changed." }
    # Unset for the question, so git answers about the file's folder and
    # nothing else (an empty value is not unset: git reads GIT_DIR='' as a path).
    $saved = @{}
    foreach ($name in 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'LC_ALL') {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name)
        if ($null -ne $saved[$name]) { Remove-Item -LiteralPath "Env:$name" }
    }
    $env:LC_ALL = 'C'   # git's own words, untranslated
    # git writes "not a git repository" to stderr. Windows PowerShell 5.1 makes
    # that line an error record: under 'Stop' it would end the script, and
    # Out-String would add "git.exe : " and a position to it, so each record is
    # turned back into its own text first.
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $said = (& $git.Source -C (Split-Path -Parent $real) rev-parse --is-inside-work-tree 2>&1 | ForEach-Object { "$_" } | Out-String).Trim()
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $old
        Remove-Item -LiteralPath Env:LC_ALL
        foreach ($name in $saved.Keys) { if ($null -ne $saved[$name]) { Set-Item -LiteralPath "Env:$name" -Value $saved[$name] } }
    }
    if ($code -eq 0 -and $said -in 'true', 'false') { throw "git says the key file $keyPath is inside a git repository (a checkout, a worktree or a .git folder), where git could pick it up. Move it outside, then run again. Nothing was changed." }
    if ($code -ne 128 -or $said -notmatch '^fatal: not a git repository \(or any of the parent directories\): \.git$') {
        throw "git could not say whether the key file $keyPath is inside a git repository, so it is refused. Run without -KeyFile and type the key, or move the file. Nothing was changed."
    }
    # The first line only; a byte-order mark and the encoding are dealt with by the reader.
    $reader = [System.IO.StreamReader]::new($keyPath)
    try { $key = [string]$reader.ReadLine() } finally { $reader.Dispose() }
    $key = $key.Trim()
    if (-not $key) { throw "The first line of the key file $keyPath is empty. Nothing was changed." }
} else {
    $secure = Read-Host -Prompt 'Resend API key (starts re_)' -AsSecureString
    $key = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
}
if (-not $key) { throw 'The key was empty. Nothing was changed.' }
if ($key -match '\s') { throw 'The key contains a space or line break. Nothing was changed.' }
if (-not $key.StartsWith('re_', [StringComparison]::Ordinal)) { throw 'A Resend API key starts with re_. This one does not. Nothing was changed.' }

# --- 1. Does Resend send with it? ------------------------------------------
# The key goes in a header. Only Resend's short error name is shown, never the
# body of its answer.
Write-Host 'Sending one test email through Resend to delivered@resend.dev...'
$body = @{
    from    = $from
    to      = @('delivered@resend.dev')
    subject = 'Snap and Log: checking a new API key'
    text    = 'scripts/set-resend-key.ps1 sent this to check a new key before saving it.'
} | ConvertTo-Json -Compress
try {
    Invoke-RestMethod -Method Post -Uri 'https://api.resend.com/emails' -ContentType 'application/json' -Body $body `
        -UserAgent 'snapandlog-set-resend-key' -TimeoutSec 30 `
        -Headers @{ Authorization = "Bearer $key"; 'Idempotency-Key' = "key-check/$([guid]::NewGuid().ToString('N'))" } | Out-Null
} catch {
    $status = $null
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    $name = ''
    try { $name = [string](($_.ErrorDetails.Message | ConvertFrom-Json).name) } catch { }
    $name = $name -replace '[^\w-]', ''
    $said = "HTTP $status$(if ($name) { " $name" })"
    if ($status -eq 401 -or ($status -eq 400 -and $name -eq 'validation_error')) {
        throw "Resend did not accept the key ($said). Copy it again from the Resend dashboard. Nothing was changed."
    }
    if ($status -eq 403) {
        throw "Resend would not send from mail.snapandlog.com with this key ($said). The key may be restricted to another domain, or the domain is no longer verified. Nothing was changed."
    }
    if ($status -eq 429) {
        throw "Resend says the account is over a limit ($said): a rate limit, or the day's or month's emails are used up. Try again later. Nothing was changed."
    }
    throw "Could not check the key with Resend ($said). Nothing was changed."
}
Write-Host '  It works.'

# --- Is it saved already? ----------------------------------------------------
# Azure documents a restart when a setting is added, removed or edited, and says
# nothing of a save that changes nothing, so step 4 could wait for a restart
# that never comes. Such a save is not made.
# The value is compared as step 3 compares it. A failed read ends with a message
# that carries none of az's output.
$live = (Invoke-Az @('webapp', 'config', 'appsettings', 'list', '-g', $group, '-n', $app,
                     '--query', "[?name=='RESEND_API_KEY'].value | [0]", '-o', 'tsv') $key `
                   'Could not read the setting RESEND_API_KEY from Azure. Nothing was changed.').Trim()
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
    if ($KeyFile) {
        Remove-Item -LiteralPath $keyPath -Force
        Write-Host "Deleted the key file $keyPath."
    }
    return
}

# az reads the setting from a file ("@path"), so the key is never an argument
# of any process.
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("snapandlog-key-" + [guid]::NewGuid().ToString('N') + '.json')
try {
    [System.IO.File]::WriteAllText($tmp, '{}', [System.Text.UTF8Encoding]::new($false))
    icacls $tmp /inheritance:r /grant:r "${env:USERNAME}:(R,W)" | Out-Null
    $json = @{ RESEND_API_KEY = $key } | ConvertTo-Json -Compress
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
                     '--query', "[?name=='RESEND_API_KEY'].value | [0]", '-o', 'tsv') $key).Trim()
if (-not [string]::Equals($live, '[the key]', [StringComparison]::Ordinal)) {
    throw 'The setting on Azure does not match the key that was typed. Check it in the Azure portal.'
}
$live = $null
Write-Host '  Azure now holds the key.'

# --- 4. Wait for the restarted app, and ask it whether email is on ----------
Write-Host 'Waiting for the restarted app to answer...'
$restarted = Wait-Restart $site $oldProcess 'mail'
if (-not $restarted) {
    throw "The key was saved and read back, but 6 minutes passed without three answers in a row from a restarted app at $site. Look at the app's log before doing anything else."
}

Write-Host ''
if (-not $oldProcess) {
    Write-Warning "The key is saved, but this script could not tell whether the process that answers is the restarted app: none was named before the save. Ask ${site}api/config in a few minutes: mail is true when email is on. Wait 5 minutes before any deploy."
} elseif ($restarted.Value -eq 'True') {
    Write-Host 'Done. The restarted app says email is on. Wait 5 minutes before any deploy.'
} else {
    Write-Warning "The key is saved, but the restarted app says email is off. The app's log says why at each start, in a line ending 'so no email is sent' (for example, PUBLIC_URL not set to https://snapandlog.com)."
}

# Azure holds the key and it read back the same, so the file is not needed.
# Any failure above stops the script before this, and leaves the file alone.
if ($KeyFile) {
    Remove-Item -LiteralPath $keyPath -Force
    Write-Host "Deleted the key file $keyPath."
}
