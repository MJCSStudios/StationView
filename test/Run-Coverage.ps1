<#
.SYNOPSIS
Runs the .NET and dashboard tests and enforces complete line and branch coverage.
.DESCRIPTION
Runs release .NET tests using test/coverage.runsettings, requires exactly one
Cobertura report, and checks that every reported line and branch is covered.
Then runs the dashboard coverage command, which compiles the TypeScript coverage
build and applies its coverage gates. Failed commands or coverage gates throw.

Paths resolve relative to this script, allowing execution from any directory.
The caller's working directory is restored even when a test or gate fails.
.NOTES
Requires the .NET 10 SDK and Node.js 22 or newer, with npm on PATH.
Restore npm dependencies in test and src/MJCS.StationView.Web before running.
.NET reports go to a unique directory under TestResults/dotnet;
dashboard reports go to TestResults/dashboard.
.EXAMPLE
powershell -File test/Run-Coverage.ps1
Runs both coverage suites from the solution root.
#>
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
# Isolate this run so stale reports cannot satisfy the coverage checks.
$results = Join-Path $projectRoot ('TestResults/dotnet/' + [guid]::NewGuid().ToString('N'))

Push-Location $projectRoot
try {
    # Collect application coverage using the assembly filters in the run settings.
    dotnet test MJCS.StationView.sln -c Release --settings test/coverage.runsettings --collect 'XPlat Code Coverage' --results-directory $results
    # Native commands need explicit exit-code checks in Windows PowerShell.
    if ($LASTEXITCODE -ne 0) {
        throw 'The .NET test run failed.'
    }

    # Reject missing or ambiguous reports before reading coverage totals.
    $report = @(Get-ChildItem -LiteralPath $results -Filter coverage.cobertura.xml -Recurse)
    if ($report.Count -ne 1) {
        throw 'Expected one .NET coverage report.'
    }

    # Compare integer totals rather than rounded rates to enforce exactly 100%.
    [xml]$coverage = Get-Content -LiteralPath $report[0].FullName -Raw
    if ([int]$coverage.coverage.'lines-covered' -ne [int]$coverage.coverage.'lines-valid' -or
        [int]$coverage.coverage.'branches-covered' -ne [int]$coverage.coverage.'branches-valid') {
        throw 'The .NET application must retain 100% line and branch coverage.'
    }

    # npm applies the dashboard line and branch coverage gates independently.
    Push-Location test
    try {
        npm run coverage
        if ($LASTEXITCODE -ne 0) {
            throw 'The dashboard tests or coverage checks failed.'
        }
    }
    # Restore the solution directory even when dashboard coverage fails.
    finally {
        Pop-Location
    }
}
# Restore the caller's directory even when .NET tests or coverage checks fail.
finally {
    Pop-Location
}
