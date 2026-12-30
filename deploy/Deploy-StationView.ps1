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

function Invoke-Checked {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw ($Executable + ' failed with exit code ' + $LASTEXITCODE) }
}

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
            if ($LASTEXITCODE -eq 0 -and [int]($version.TrimStart('v').Split('.')[0]) -ge 22) {
                return $candidate
            }
        }
    }
    throw 'Node.js 22 or newer is required. Install it and run this launcher again.'
}

try {
    . (Join-Path $PSScriptRoot 'DeploymentSettings.ps1')
    $settings = Get-StationViewDeploymentSettings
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
