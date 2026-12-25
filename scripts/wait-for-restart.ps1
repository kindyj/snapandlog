# Waits for the app to have restarted after a setting was saved. Dot-sourced by set-resend-key.ps1,
# set-fdc-key.ps1 and set-anthropic-key.ps1; it does nothing by itself.
#
# The old process goes on answering while the new one starts, so "the site answers" does not say
# which of them answered. /api/version names a random id of the process that answers ("process"):
# read it before the save, then wait for another. test/restart-wait.test.js runs the three scripts'
# steps 2 to 4 against stand-ins.

# The id of the process that answers, or $null when no answer names one.
function Get-AppProcess([string]$site) {
    try { $said = Invoke-RestMethod -Uri "${site}api/version" -TimeoutSec 20 } catch { return $null }
    if ([string]$said.process -cmatch '^[0-9a-f]{16}$') { return [string]$said.process }
    return $null
}

# Call before the save: the id of the process that is running now, asked up to three times.
function Get-OldProcess([string]$site) {
    for ($i = 0; $i -lt 3; $i++) {
        $old = Get-AppProcess $site
        if ($old) { return $old }
        Start-Sleep -Seconds 5
    }
    Write-Warning 'The app did not name its process before the save, so the first one to answer afterwards is taken to be the restarted app.'
}

# Call after the save. Waits until a process other than $old has answered three times in a row and,
# with -Field, has given the same value of that field of /api/config each time (a single answer can
# still come from the old process). Returns { Value }, or $null after 6 minutes.
function Wait-Restart([string]$site, [string]$old, [string]$field) {
    $deadline = (Get-Date).AddMinutes(6)
    $last = $null
    $count = 0
    while ((Get-Date) -lt $deadline) {
        $value = $null
        $process = Get-AppProcess $site
        if ($process -and $process -cne $old) {
            if (-not $field) {
                $value = 'up'
            } else {
                try { $value = [string](Invoke-RestMethod -Uri "${site}api/config" -TimeoutSec 20).$field } catch { }
            }
        }
        $count = if ($null -eq $value) { 0 } elseif ($value -ceq $last) { $count + 1 } else { 1 }
        $last = $value
        if ($count -ge 3) { return [pscustomobject]@{ Value = $value } }
        Start-Sleep -Seconds 5
    }
}
