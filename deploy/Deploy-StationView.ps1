<#
.SYNOPSIS
Builds, tests, packages, and deploys StationView to the configured Raspberry Pi.
.DESCRIPTION
Loads private deployment settings, applies explicitly supplied target overrides,
and publishes a framework-dependent linux-arm release. Runs coverage unless
SkipTests is set, writes a release marker, and creates a uniquely named archive.
For deployment, checks SSH and remote prerequisites, uploads the archive and
Deploy-Release.py, then invokes that helper for backup, activation, and health checks.
.PARAMETER HostName
SSH host override; defaults to the shared deployment settings.
.PARAMETER UserName
SSH account override; defaults to the shared deployment settings.
.PARAMETER KeyPath
Local SSH private-key path override.
.PARAMETER RemoteRoot
Absolute remote installation root override.
.PARAMETER ServiceName
Remote service name override.
.PARAMETER SkipTests
Skips the test and coverage stage when building the package.
.PARAMETER BuildOnly
Creates the local package without connecting or deploying. Target validation is
skipped unless ValidateOnly is also supplied. Shared settings are still loaded.
.PARAMETER ValidateOnly
Validates target settings and the SSH key, then exits before building or connecting.
Takes precedence over BuildOnly.
.NOTES
Requires .NET SDK 10 or newer, Node.js 26 or newer, npm, and tar. Deployment also
requires Windows OpenSSH, an accessible key, and remote noninteractive sudo/Python.
Packages are written under artifacts/deploy. Exits 0 on success and 1 on failure.
.EXAMPLE
powershell -File deploy/Deploy-StationView.ps1 -BuildOnly
Builds and checks a package locally without deploying it.
.EXAMPLE
powershell -File deploy/Deploy-StationView.ps1 -ValidateOnly
Checks configured target values and key existence without connecting.
#>
[CmdletBinding()]
param(
    [string]$HostName = '',
    [string]$UserName = '',
    [string]$KeyPath = '',
    [string]$RemoteRoot = '',
    [string]$ServiceName = '',
    [switch]$SkipTests,
    [switch]$BuildOnly,
    [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

<#
.SYNOPSIS
Runs a native command and throws when it returns a nonzero exit code.
.PARAMETER Executable
Command name or executable path.
.PARAMETER Arguments
Arguments passed as an array to preserve argument boundaries.
#>
function Invoke-Checked {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw ($Executable + ' failed with exit code ' + $LASTEXITCODE) }
}

<#
.SYNOPSIS
Finds a working Node.js executable with major version 22 or newer.
.DESCRIPTION
Checks PATH first, followed by installed Codex runtime candidates. Throws if no
candidate exists and reports a supported version.
.OUTPUTS
System.String. Path to the selected Node.js executable.
#>
function Find-ModernNode {
    # Prefer an installed Node; the Codex runtime is a fallback on this workstation.
    $candidates = @()
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCommand) { $candidates += $nodeCommand.Source }
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = @(Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue)
        foreach ($package in $packages) {
            $candidates += Join-Path $package.InstallLocation 'dependencies\node\bin\node.exe'
        }
    }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) {
            $version = & $candidate --version
            if ($LASTEXITCODE -eq 0 -and [int]($version.TrimStart('v').Split('.')[0]) -ge 26) {
                return $candidate
            }
        }
    }
    throw 'Node.js 26 or newer is required. Install it and run this launcher again.'
}

try {
    . (Join-Path $PSScriptRoot 'DeploymentSettings.ps1')
    $settings = Get-StationViewDeploymentSettings
    # Explicit command-line values take precedence over loaded private settings.
    foreach ($name in @('HostName', 'UserName', 'KeyPath', 'RemoteRoot', 'ServiceName')) {
        if ($PSBoundParameters.ContainsKey($name)) { $settings[$name] = Get-Variable -Name $name -ValueOnly }
        else { Set-Variable -Name $name -Value $settings[$name] }
    }
    if (!$BuildOnly -or $ValidateOnly) { Assert-StationViewDeploymentSettings -Settings $settings -RequireKey }
    if ($ValidateOnly) {
        Write-Host 'Deployment settings and SSH key validated; no connection or deployment performed.'
        exit 0
    }
    $nodePath = Find-ModernNode
    $env:PATH = (Split-Path $nodePath -Parent) + ';' + $env:PATH
    $dotnet = (Get-Command dotnet.exe -ErrorAction Stop).Source
    $tar = (Get-Command tar.exe -ErrorAction Stop).Source
    $sdk = & $dotnet --version
    if ([int]$sdk.Split('.')[0] -lt 10) { throw '.NET SDK 10 or newer is required.' }
    $release = 'stationview-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
    $artifacts = Join-Path $projectRoot ('artifacts\deploy\' + $release)
    $publish = Join-Path $artifacts 'publish'
    New-Item -ItemType Directory -Path $publish -Force | Out-Null
    Write-Host ('Building ' + $release) -ForegroundColor Cyan
    Push-Location $projectRoot
    try {
        Invoke-Checked -Executable $dotnet -Arguments @('publish','src/MJCS.StationView.Web','-c','Release','-r','linux-arm',
            '--self-contained','false','-p:UseAppHost=false','-o',$publish)
        if (!$SkipTests) {
            if (!(Test-Path -LiteralPath 'test\node_modules\c8')) {
                Invoke-Checked -Executable 'npm.cmd' -Arguments @('--prefix','test','ci','--no-audit','--no-fund')
            }
            & (Join-Path $projectRoot 'test\Run-Coverage.ps1')
            if ($LASTEXITCODE -ne 0) { throw 'Coverage checks failed.' }
        }
        # A unique marker makes health checks prove the requested release is serving.
        @{ releaseId=$release; builtUtc=[DateTime]::UtcNow.ToString('O') } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $publish 'wwwroot\deployment.json') -Encoding UTF8
        $archive = Join-Path $artifacts ($release + '.tar.gz')
        Invoke-Checked -Executable $tar -Arguments @('-czf',$archive,'-C',$publish,'.')
    }
    finally { Pop-Location }
    if ($BuildOnly) {
        Write-Host ('Package ready: ' + $archive) -ForegroundColor Green
        exit 0
    }
    if (!(Test-Path -LiteralPath $KeyPath)) { throw ('SSH key not found: ' + $KeyPath) }
    $ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
    $scp = Join-Path $env:WINDIR 'System32\OpenSSH\scp.exe'
    $target = $UserName + '@' + $HostName
    $options = @('-i',$KeyPath,'-o','BatchMode=yes','-o','ConnectTimeout=10')
    Write-Host ('Checking SSH access to ' + $target) -ForegroundColor Cyan
    & $ssh @options $target 'true'
    if ($LASTEXITCODE -ne 0) {
        # The console accepts an encrypted key's passphrase locally, never in a file.
        $agent = Get-Service ssh-agent -ErrorAction SilentlyContinue
        if ($agent -and $agent.Status -ne 'Running') {
            try { Start-Service ssh-agent -ErrorAction Stop }
            catch { throw 'Start the Windows OpenSSH Authentication Agent service and rerun the launcher.' }
        }
        Invoke-Checked -Executable (Join-Path $env:WINDIR 'System32\OpenSSH\ssh-add.exe') -Arguments @($KeyPath)
        Invoke-Checked -Executable $ssh -Arguments ($options + @($target,'true'))
    }
    # Confirm required remote tools and persistent files before uploading a release.
    $preflight = "sudo -n true && test -f $RemoteRoot/start.sh && test -f $RemoteRoot/data/weather.sqlite && mkdir -p $RemoteRoot/staging && python3 --version"
    Invoke-Checked -Executable $ssh -Arguments ($options + @($target,$preflight))
    Write-Host 'Uploading release...' -ForegroundColor Cyan
    Invoke-Checked -Executable $scp -Arguments ($options + @($archive,($target + ':' + $RemoteRoot + '/staging/' + $release + '.tar.gz')))
    $helper = Join-Path $projectRoot 'deploy\raspberry-pi\Deploy-Release.py'
    Invoke-Checked -Executable $scp -Arguments ($options + @($helper,($target + ':' + $RemoteRoot + '/staging/Deploy-Release.py')))
    Write-Host 'Backing up, activating, and checking HTTP/HTTPS...' -ForegroundColor Cyan
    $activate = "python3 $RemoteRoot/staging/Deploy-Release.py --root $RemoteRoot --release $release --service $ServiceName"
    Invoke-Checked -Executable $ssh -Arguments ($options + @($target,$activate))
    Write-Host 'Deployment succeeded.' -ForegroundColor Green
    Write-Host ('Dashboard: https://' + $HostName + ':9043/')
    exit 0
}
catch {
    Write-Host ('Deployment failed: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
