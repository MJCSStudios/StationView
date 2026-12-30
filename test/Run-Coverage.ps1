# Run from any directory with .NET 10 and Node.js 22 or newer available on PATH.
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$results = Join-Path $projectRoot ('TestResults/dotnet/' + [guid]::NewGuid().ToString('N'))

Push-Location $projectRoot
try {
    dotnet test MJCS.StationView.sln -c Release --settings test/coverage.runsettings --collect 'XPlat Code Coverage' --results-directory $results
    if ($LASTEXITCODE -ne 0) {
        throw 'The .NET test run failed.'
    }

    $report = @(Get-ChildItem -LiteralPath $results -Filter coverage.cobertura.xml -Recurse)
    if ($report.Count -ne 1) {
        throw 'Expected one .NET coverage report.'
    }

    [xml]$coverage = Get-Content -LiteralPath $report[0].FullName -Raw
    if ([int]$coverage.coverage.'lines-covered' -ne [int]$coverage.coverage.'lines-valid' -or
        [int]$coverage.coverage.'branches-covered' -ne [int]$coverage.coverage.'branches-valid') {
        throw 'The .NET application must retain 100% line and branch coverage.'
    }

    Push-Location test
    try {
        npm run coverage
        if ($LASTEXITCODE -ne 0) {
            throw 'The dashboard tests or coverage checks failed.'
        }
    }
    finally {
        Pop-Location
    }
}
finally {
    Pop-Location
}
