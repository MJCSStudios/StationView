$ErrorActionPreference = 'Stop'
try {
    Write-Host 'StationView: secure Backblaze setup on the Pi'
    Write-Host 'Enter bucket details and credentials below. Secret input is hidden.'
    Write-Host 'Keep this window open if an error appears.'
    . (Join-Path $PSScriptRoot '../DeploymentSettings.ps1')
    $settings = Get-StationViewDeploymentSettings
    Assert-StationViewDeploymentSettings -Settings $settings -RequireKey
    $ssh = Join-Path $env:WINDIR 'System32/OpenSSH/ssh.exe'
    $target = $settings['UserName'] + '@' + $settings['HostName']
    & $ssh -t -i $settings['KeyPath'] -o BatchMode=yes -o ConnectTimeout=15 $target 'sudo /usr/local/sbin/stationview-backup-configure'
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Setup stopped with exit code $LASTEXITCODE. Leave this window open for review." -ForegroundColor Red
    } else {
        Write-Host 'Setup completed. Backups and restore verification succeeded.' -ForegroundColor Green
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
}
Write-Host 'This window will remain open. You may close it after the result is verified.'
