# Waits for the app to have restarted after a setting was saved. Dot-sourced by set-resend-key.ps1,
# set-fdc-key.ps1 and set-anthropic-key.ps1; it does nothing by itself.
#
# The old process can go on answering while the new one starts, so "the site answers" does not say
# which of them answered. /api/version names a random id of the process that answers ("process"):
# read it before the save, then wait for another. test/restart-wait.test.js runs the three scripts'
# steps 2 to 4 against stand-ins.

# The id of the process that answers, or $null when the request fails or the answer names none.
function Get-AppProcess([string]$site) {
    try { $said = Invoke-RestMethod -Uri "${site}api/version" -TimeoutSec 20 } catch { return $null }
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
# first.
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
        if ($null -eq $value) { $count = 0 }
        elseif ($value -ceq $last) { $count++ }
        else { $count = 1; $last = $value }
        if ($count -ge 3) { return [pscustomobject]@{ Value = $value } }
        Start-Sleep -Seconds 5
    }
}
