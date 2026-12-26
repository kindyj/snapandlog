# Waits for the app to have restarted after a setting was saved. Dot-sourced by set-resend-key.ps1,
# set-fdc-key.ps1, set-anthropic-key.ps1 and set-apple-signin-key.ps1; run alone it only defines
# what they call.
#
# The old process can go on answering while the new one starts, so "the site answers" does not say
# which of them answered. /api/version names a random id of the process that answers ("process"):
# read it before the save, then wait for another. test/restart-wait.test.js runs the four scripts,
# from the check of what is saved already to the end, against stand-ins.

Add-Type -AssemblyName System.Net.Http

$AskSeconds = 20    # the longest one request is waited for, its whole answer included
$WaitSeconds = 360  # how long Wait-Restart waits

# The JSON at $uri, or $null when the request fails or the whole answer has not arrived in $seconds
# seconds. Not Invoke-RestMethod: its -TimeoutSec does not end the reading of an answer that stalls
# after its headers.
function Get-Answer([string]$uri, [double]$seconds) {
    $client = [System.Net.Http.HttpClient]::new()
    try {
        # Shaped like Invoke-WebRequest's own, as set-origin-secret.ps1 sends to the same site.
        $client.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT; snapandlog key script) PowerShell/$($PSVersionTable.PSVersion)")
        $said = $client.GetStringAsync($uri)
        # Never below 0: a wait of -1 milliseconds is one with no end.
        if (-not $said.Wait([TimeSpan]::FromSeconds([Math]::Max(0, $seconds)))) { return $null }
        return $said.Result | ConvertFrom-Json
    } catch {
        return $null
    } finally {
        $client.Dispose()
    }
}

# The id of the process that answers, or $null when the request fails or the answer names none.
function Get-AppProcess([string]$site, [double]$seconds = $AskSeconds) {
    $said = Get-Answer "${site}api/version" $seconds
    if ([string]$said.process -cmatch '^[0-9a-f]{16}$') { return [string]$said.process }
    return $null
}

# Call before the save: the id of the process that answers now, asked up to three times. Returns
# nothing, with a warning, when none of the three names one.
function Get-OldProcess([string]$site) {
    for ($i = 0; $i -lt 3; $i++) {
        $old = Get-AppProcess $site
        if ($old) { return $old }
        Start-Sleep -Seconds 5
    }
    Write-Warning 'The app did not name its process before the save, so this script cannot tell whether the one that answers afterwards is the restarted app.'
}

# Call after the save. Each round asks /api/version and, when that names a process other than $old
# (any process, when $old is empty) and $field is given, asks /api/config for that field. Returns
# { Value } after three such rounds in a row, with the same value of the field: more than one,
# because /api/config can still be answered by the old process. Returns nothing when 6 minutes pass
# first; no request is waited for past them.
function Wait-Restart([string]$site, [string]$old, [string]$field) {
    $deadline = (Get-Date).AddSeconds($WaitSeconds)
    function Get-Left { [Math]::Min($AskSeconds, ($deadline - (Get-Date)).TotalSeconds) }
    $last = $null
    $count = 0
    while ((Get-Date) -lt $deadline) {
        $value = $null
        $process = Get-AppProcess $site (Get-Left)
        if ($process -and $process -cne $old) {
            if (-not $field) {
                $value = 'up'
            } else {
                $config = Get-Answer "${site}api/config" (Get-Left)
                if ($null -ne $config) { $value = [string]$config.$field }
            }
        }
        if ($null -eq $value) { $count = 0 }
        elseif ($value -ceq $last) { $count++ }
        else { $count = 1; $last = $value }
        if ($count -ge 3) { return [pscustomobject]@{ Value = $value } }
        Start-Sleep -Seconds 5
    }
}
