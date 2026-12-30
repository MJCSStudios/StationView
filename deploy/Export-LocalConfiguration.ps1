<#
.SYNOPSIS
Renders private maintenance configuration into .local/rendered.
.DESCRIPTION
Loads shared deployment settings and substitutes the remote root and account
into the export and backfill service templates. Writes deployment.env and
backfill.env after validating their values. Existing rendered files are replaced.
Files are generated locally; this script does not upload or install them.
.NOTES
Requires .NET user-secrets access and the private deployment/maintenance settings.
Output uses UTF-8 without a byte-order mark. Keep rendered values out of source control.
.EXAMPLE
powershell -File deploy/Export-LocalConfiguration.ps1
Renders the maintenance files using the configured private settings.
#>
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
# Render account and installation paths from the shared service templates.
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
# Backfill settings are validated separately before writing their environment file.
$start = $settings['Maintenance:BackfillStart']
$zone = $settings['Maintenance:BackfillTimeZone']
if ($start -notmatch '^\d{4}-\d{2}-\d{2}$' -or $zone -notmatch '^[A-Za-z0-9_+/-]+$') {
    throw 'Configure Maintenance:BackfillStart and Maintenance:BackfillTimeZone in user secrets.'
}
$backfill = "BACKFILL_START=$start`nBACKFILL_TIMEZONE=$zone`n"
[System.IO.File]::WriteAllText((Join-Path $output 'backfill.env'), $backfill, $encoding)
Write-Host 'Private maintenance files rendered under .local/rendered. No remote changes made.'
