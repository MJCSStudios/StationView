param(
    [string]$OutputDirectory = (Join-Path ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))) 'data\wunderground-exports')
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../deploy/DeploymentSettings.ps1')
$settings = Get-StationViewDeploymentSettings
Assert-StationViewDeploymentSettings -Settings $settings -RequireKey
$ssh = Join-Path $env:WINDIR 'System32/OpenSSH/scp.exe'
$key = $settings['KeyPath']
$remote = $settings['UserName'] + '@' + $settings['HostName'] + ':' + $settings['RemoteRoot'] + '/data/wunderground-export/'
$allowedStations = @($settings['ExportStations'] -split ',' | Where-Object { $_ })
if ($allowedStations.Count -eq 0 -or @($allowedStations | Where-Object { $_ -cnotmatch '^[A-Z0-9]+$' }).Count -gt 0) {
    throw 'Configure Deployment:ExportStations as comma-separated station IDs in user secrets.'
}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$statusTemporary = Join-Path $OutputDirectory 'status.download.json'
try {
    & $ssh -q -o BatchMode=yes -o ConnectTimeout=10 -i $key ($remote + 'status.json') $statusTemporary
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the export status from the Pi.' }
    $status = Get-Content -LiteralPath $statusTemporary -Raw | ConvertFrom-Json
    $indexPath = Join-Path $OutputDirectory 'last-synced.json'
    $index = @{}
    if (Test-Path -LiteralPath $indexPath) {
        $previous = Get-Content -LiteralPath $indexPath -Raw | ConvertFrom-Json
        foreach ($property in $previous.PSObject.Properties) { $index[$property.Name] = [long]$property.Value }
    }
    foreach ($station in $status.stations) {
        # Only configured stations may select filenames for the local copy.
        if (!(Test-StationViewExportFile -FileName $station.file -AllowedStations $allowedStations)) {
            throw 'Unexpected export filename.'
        }
        $destination = Join-Path $OutputDirectory $station.file
        if ($index.ContainsKey($station.file) -and $index[$station.file] -eq $station.rows -and (Test-Path -LiteralPath $destination)) {
            continue
        }
        $temporary = $destination + '.download'
        & $ssh -q -o BatchMode=yes -o ConnectTimeout=10 -i $key ($remote + $station.file) $temporary
        if ($LASTEXITCODE -ne 0) { throw 'A CSV transfer did not complete.' }
        Move-Item -LiteralPath $temporary -Destination $destination -Force
        $index[$station.file] = [long]$station.rows
        $index | ConvertTo-Json | Set-Content -LiteralPath $indexPath -Encoding UTF8
    }
    $index | ConvertTo-Json | Set-Content -LiteralPath $indexPath -Encoding UTF8
    Move-Item -LiteralPath $statusTemporary -Destination (Join-Path $OutputDirectory 'status.json') -Force
    if ($status.status -eq 'complete') {
        Unregister-ScheduledTask -TaskName 'StationView-WundergroundCsvSync' -Confirm:$false -ErrorAction SilentlyContinue
    }
    Write-Output ('Export status: ' + $status.status)
}
catch {
    # No credential values or authenticated API URLs are handled by this sync job.
    Write-Error $_
    exit 1
}
