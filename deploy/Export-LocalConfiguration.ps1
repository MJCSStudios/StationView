# Render private maintenance configuration locally; never upload or install automatically.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'DeploymentSettings.ps1')
$settings = Get-StationViewDeploymentSettings
Assert-StationViewDeploymentSettings -Settings $settings
$output = Join-Path $PSScriptRoot '../.local/rendered'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$encoding = [System.Text.UTF8Encoding]::new($false)
foreach ($name in @('stationview-wunderground-export.service', 'wunderground-backfill.service')) {
    $text = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot $name))
    $text = $text.Replace('/srv/stationview', $settings['RemoteRoot']).Replace('User=stationview', ('User=' + $settings['UserName'])).Replace('Group=stationview', ('Group=' + $settings['UserName']))
    [System.IO.File]::WriteAllText((Join-Path $output $name), $text, $encoding)
}
$values = [ordered]@{
    STATIONVIEW_ROOT = $settings['RemoteRoot']
    STATIONVIEW_USER = $settings['UserName']
    STATIONVIEW_GROUP = $settings['UserName']
    STATIONVIEW_BACKUP_HOST = $settings['BackupHost']
    STATIONVIEW_TLS_DNS_NAMES = $settings['CertificateDnsNames']
}
$lines = foreach ($entry in $values.GetEnumerator()) {
    # Restrict values to shell-safe configuration text; never interpolate shell expressions.
    if (!$entry.Value -or $entry.Value -notmatch '^[A-Za-z0-9_./,@-]+$') { throw 'Invalid private maintenance setting.' }
    $entry.Key + "='" + $entry.Value + "'"
}
[System.IO.File]::WriteAllText((Join-Path $output 'deployment.env'), (($lines -join "`n") + "`n"), $encoding)
$start = $settings['Maintenance:BackfillStart']
$zone = $settings['Maintenance:BackfillTimeZone']
if ($start -notmatch '^\d{4}-\d{2}-\d{2}$' -or $zone -notmatch '^[A-Za-z0-9_+/-]+$') {
    throw 'Configure Maintenance:BackfillStart and Maintenance:BackfillTimeZone in user secrets.'
}
$backfill = "BACKFILL_START=$start`nBACKFILL_TIMEZONE=$zone`n"
[System.IO.File]::WriteAllText((Join-Path $output 'backfill.env'), $backfill, $encoding)
Write-Host 'Private maintenance files rendered under .local/rendered. No remote changes made.'
