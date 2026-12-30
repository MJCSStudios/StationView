<#
.SYNOPSIS
Opens interactive Backblaze backup configuration on the configured Pi.
.DESCRIPTION
Loads and validates private target settings, then starts an SSH terminal that
runs sudo /usr/local/sbin/stationview-backup-configure. The remote helper prompts
for bucket details and credentials and performs backup/restore verification.
Reports the remote exit status or caught error for review.
.NOTES
Requires .NET user-secrets access, Windows OpenSSH, an already usable SSH key,
and the installed remote configuration helper. Run in an interactive console.
The script does not close the calling window; any window lifetime is controlled
by the launcher. No credentials are accepted as script parameters.
.EXAMPLE
powershell -NoExit -File deploy/backblaze/Configure-Backblaze.ps1
Runs setup interactively and keeps the PowerShell window open afterward.
#>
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
    # Allocate a terminal for remote prompts; SSH authentication remains noninteractive.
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
