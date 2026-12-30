<#
.SYNOPSIS
Provides shared deployment settings and validation helpers.
.DESCRIPTION
Dot-source this file to load its functions. Settings come from .NET user secrets
and optional private local overrides. Loading the functions performs no deployment.
.NOTES
Returned settings can contain private values; do not print or commit them.
#>
# Shared by deployment, backup setup, and export synchronization. Never print settings.
<#
.SYNOPSIS
Loads deployment and maintenance settings into a hashtable.
.DESCRIPTION
Starts with the default service name, loads user secrets, then applies matching
local JSON values as overrides. Deployment: prefixes are removed from returned
keys; Maintenance: prefixes are retained. Other configuration keys are ignored.
.PARAMETER SecretsId
Optional user-secrets identifier. When omitted, reads the single UserSecretsId
from the web project file.
.PARAMETER LocalConfigurationPath
Optional override JSON file; defaults to .local/deployment.json. A missing file
is ignored. Invalid JSON or an unsuccessful user-secrets command throws.
.OUTPUTS
System.Collections.Hashtable. Private deployment and maintenance settings.
#>
function Get-StationViewDeploymentSettings {
    [CmdletBinding()]
    param(
        [string]$SecretsId = '',
        [string]$LocalConfigurationPath = (Join-Path $PSScriptRoot '../.local/deployment.json')
    )
    if (!$SecretsId) {
        [xml]$project = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../src/MJCS.StationView.Web/MJCS.StationView.Web.csproj') -Raw
        $identifiers = @($project.SelectNodes('//UserSecretsId'))
        if ($identifiers.Count -ne 1) { throw 'The web project must declare exactly one UserSecretsId.' }
        $SecretsId = $identifiers[0].InnerText
    }
    $settings = @{ ServiceName = 'stationview' }
    # Use the supported CLI instead of depending on the user-secrets storage layout.
    $output = @(& dotnet user-secrets list --id $SecretsId --json 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Unable to read deployment user secrets.' }
    $text = $output -join "`n"
    # Extract the JSON object from CLI output that may include surrounding text.
    $begin = $text.IndexOf('{')
    $end = $text.LastIndexOf('}')
    if ($begin -ge 0 -and $end -ge $begin) {
        try { $values = $text.Substring($begin, $end - $begin + 1) | ConvertFrom-Json }
        catch { throw 'Invalid deployment user-secrets JSON.' }
        foreach ($property in $values.PSObject.Properties) {
            if ($property.Name.StartsWith('Deployment:')) {
                $settings[$property.Name.Substring(11)] = [string]$property.Value
            } elseif ($property.Name.StartsWith('Maintenance:')) {
                $settings[$property.Name] = [string]$property.Value
            }
        }
    }
    if (Test-Path -LiteralPath $LocalConfigurationPath) {
        try { $values = Get-Content -LiteralPath $LocalConfigurationPath -Raw | ConvertFrom-Json }
        catch { throw 'Invalid local deployment configuration JSON.' }
        foreach ($property in $values.PSObject.Properties) {
            if ($property.Name.StartsWith('Deployment:')) {
                $settings[$property.Name.Substring(11)] = [string]$property.Value
            } elseif ($property.Name.StartsWith('Maintenance:')) {
                $settings[$property.Name] = [string]$property.Value
            }
        }
    }
    return $settings
}

<#
.SYNOPSIS
Validates target settings and optionally checks for an SSH key file.
.DESCRIPTION
Rejects unsupported host, user, service, and remote path characters, including
parent-directory path segments. Throws on invalid settings without connecting.
.PARAMETER Settings
Settings dictionary returned by Get-StationViewDeploymentSettings.
.PARAMETER RequireKey
Also requires KeyPath to identify an existing local file.
.OUTPUTS
None. Successful validation returns without output.
#>
function Assert-StationViewDeploymentSettings {
    param([System.Collections.IDictionary]$Settings, [switch]$RequireKey)
    if ($Settings['HostName'] -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]*$' -or
        $Settings['UserName'] -notmatch '^[A-Za-z_][A-Za-z0-9_-]*$' -or
        $Settings['ServiceName'] -notmatch '^[A-Za-z0-9][A-Za-z0-9_.@-]*$' -or
        $Settings['RemoteRoot'] -notmatch '^/[A-Za-z0-9_./-]+$' -or
        $Settings['RemoteRoot'].Split('/') -contains '..') {
        throw 'Configure a valid deployment target in user secrets; see deploy/DEPLOYMENT.md.'
    }
    if ($RequireKey -and (!$Settings['KeyPath'] -or !(Test-Path -LiteralPath $Settings['KeyPath'] -PathType Leaf))) {
        throw 'Configure an existing SSH key with Deployment:KeyPath in user secrets.'
    }
}


<#
.SYNOPSIS
Checks whether an export filename belongs to an allowed station.
.PARAMETER FileName
Bare filename in STATION-observations.csv or STATION-observations.partial.csv form.
.PARAMETER AllowedStations
Station identifiers permitted by the caller; comparisons are case-sensitive.
.OUTPUTS
System.Boolean. True only for an allowed station and exact filename pattern.
#>
function Test-StationViewExportFile {
    param([string]$FileName, [string[]]$AllowedStations)
    # Reject traversal, nested paths, case changes, and unconfigured stations.
    return $FileName -cmatch '^([A-Z0-9]+)-observations(\.partial)?\.csv$' -and
        $AllowedStations -ccontains $Matches[1]
}
