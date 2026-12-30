# StationView code coverage

Coverage snapshot after the test runner compatibility fix. All **113 .NET tests** and **62 dashboard tests** pass.

The 34 isolated Python maintenance tests also pass, including six private-configuration tests and the localhost HTTPS deployment check. These tests run separately from the application coverage gates.

History legend tests cover independent series visibility, hover exclusion, refresh persistence, hiding every series, restoring a series, and keyboard focus retention. Line and branch coverage remain 100%.

Forecast assertions verify numeric month/day dates alongside daily card labels and in the responsive table.

All three C# application projects and every dashboard TypeScript source file have **100% line and branch coverage**.

The coverage filters include MJCS.StationView.Models, MJCS.StationView.Persistence, and MJCS.StationView.Web. Generated C# source under obj/ and test assemblies are excluded. These exclusions were preserved.

Header archive totals also cover empty archives, sparse local dates, daylight-saving boundaries, old history, API updates, and refreshed browser counts.

The showcase layout additionally retains outdoor and room temperature trends, condition-icon synchronization, readable units, the pressure dial, and widget history actions. Edge layout checks cover 2560, 1600, 1280, 850, and 375 pixel widths.

Humidity and UV gauges cover bounded visual values, UV risk bands, and missing-reading pointers. Edge checks verify responsive layouts from 375 to 2560 pixels, including indoor/outdoor row alignment.

Forecast tests cover hourly provider requests, persistence across restarts, location-specific cache isolation, five-minute-to-hourly retry backoff, cancellation, invalid provider responses, stale/expired periods, cache-only API responses, browser offline fallback, and default-on modal visibility preferences. Edge checks cover forecast selection and responsive rendering from 375 to 2560 pixels.

Daily and hourly forecasts have independent persistent caches and retry state. Hourly coverage also exercises paging, station-local time labels, saved view preferences, loading races, and offline view switching.

Rainfall widget tests cover active rate priority, one-hour-average labeling, light-rain precision, dry/missing-rate fallback, and retained daily totals in both views.

Mobile forecast tables share daily/hourly selection and detail announcements with desktop cards. Browser checks cover the 570px boundary, phone widths down to 320px, table scrolling, row selection and paging.

Forecast tables now cover the 1000px and 850px layouts as well as phones. Edge assertions verify that the entire table fits its container without horizontal scrolling from 320px through 1000px; larger screens retain cards.

## Scenarios exercised

The tests include valid and invalid station measurements, derived weather dependencies, calendar boundaries, sensor naming, legacy upload metadata, SQLite history and summaries, refresh races, cancellation, sparse charts, browser storage failures, modal dragging, widget ordering and auto-scroll, reporting failures, and Full View extrema dates, full-resolution data tables, date-picker gaps, pagination, daylight-saving day boundaries, sensor-driven condition logos including lightning, missing and stale readings, JSON log properties, 90-day file retention, request timing, credential sanitization, cancellation/failure logging, saved station coordinates, solar daylight calculations including leap years and polar conditions, and browser geolocation permission/success/failure paths, locally bundled Bootstrap 6 components, native picker date allow-lists and calendar reopening.

Dashboard tests run with a simulated DOM. Coverage records execution of source lines and decision paths.

Two unreachable fallbacks were simplified. The legacy upload handler requires the HTTP request feature already used by its request object. The outdoor-only rendering path uses its Outdoor heading directly. Successful refresh returns follow their cleanup blocks, preserving the early returns for cancellation, superseded requests, and empty widget selections.

## Run both coverage gates

Use the .NET 10 SDK and Node.js 26 or newer with npm on PATH. Install dashboard test dependencies once.

~~~powershell
npm --prefix test ci
powershell -File test/Run-Coverage.ps1
~~~

The runner fails if either application suite has less than 100% line or branch coverage. It runs the release .NET suite, checks the newly generated Cobertura report, and runs the dashboard coverage command.

## Reports

Coverlet writes Cobertura and OpenCover XML under TestResults/dotnet/<run-id>/. Dashboard reports map to the original TypeScript source files.

- Dashboard HTML report at TestResults/dashboard/index.html.
- Dashboard Cobertura report at TestResults/dashboard/cobertura-coverage.xml.
- Filter configuration at test/coverage.runsettings.
- Dashboard coverage command at test/package.json.

## Historical backfill maintenance tests

The standalone Python importer has 13 behavioral tests under test/tools/. Run python3 -m unittest discover -s test/tools -v. These use isolated SQLite fixtures and mocked HTTP responses; they do not use API quota and are separate from the application coverage gates. See deploy/WUNDERGROUND-BACKFILL.md.

Wide-screen browser checks verify matching Garage/Pressure and Bedroom/Solar row heights, aligned group headings, and no overflow across desktop and phone sizes. Pause/resume regression assertions cover the locally bundled Bootstrap Icons assets and accessible icon-only state.

Header coverage includes the live seconds clock while polling is paused, retained logo/moon/controls, and fresh/stale/error status indicators. Desktop and phone layouts were inspected in Edge.

The remote deployment installer has seven additional isolated Python tests in test/tools/test_deployment.py, including simulated startup-failure rollback. These maintenance tests are separate from the application coverage gates.

Canvas Gauges tests cover reused pressure/wind instances, full numeric precision, missing readings, reduced-motion behavior, cardinal labels and 0/360-degree wrapping. The third-party drawing boundary is mocked in unit tests; actual canvases and responsive sizing are inspected in Edge.

## GitHub preparation verification

The initial repository preparation passed all 109 .NET tests, 62 dashboard tests, and 27 Linux maintenance tests. Application line and branch coverage remain 100%. A clean export of the staged source built successfully without local databases, node_modules, or generated assets, with zero build warnings or errors. GitHub Actions runs the application coverage gates on Windows and maintenance tests on Linux; the hosted workflow itself will first run after a push.
## NLog migration verification

The NLog migration passed all 111 .NET tests and 62 dashboard tests with 100% application line and branch coverage in an isolated export of the checked-in source plus the logging changes. Logging regression tests cover JSON properties and exceptions, credential filtering in event and scope properties, request correlation, configured levels, 90-day retention including existing log files, and 10 MB rollover without losing prior data.

The subsequent model class verification passed these same coverage gates in the current working tree, including the contract refactor and NLog migration.

## Model class conversion verification

All 17 record types in MJCS.StationView.Models, including the TemperatureRange record struct, were converted to sealed classes with documented init-only properties. Constructor values, optional temperature dates, JSON property names, and ChartReading's default-value omission remain intact. Statistics accumulation constructs replacement class instances instead of using record copy expressions. Persistence tests compare public property values rather than record equality.

The complete working-tree coverage run passed all 111 .NET tests and 62 dashboard tests, retaining 100% line and branch coverage for all three application assemblies and dashboard TypeScript sources.

The remaining solution records (WeatherSettings, HistoryWindow, and ForecastRetryState) are now sealed classes with XML documentation on every property. WeatherSettings is in its own WeatherSettings.cs file. Missing forecast retry entries explicitly retain the former struct defaults, so initial refresh and subsequent backoff behavior stay covered. No record declarations remain in solution source. The complete coverage gates passed again: 111 .NET tests, 62 dashboard tests, and 100% application line and branch coverage.

## Node.js 26 LTS verification

The Release build passed on Node.js 26.13.1 with zero warnings or errors. All 62 dashboard tests passed with 100% line and branch coverage. The combined coverage runner stopped before executing .NET tests because Microsoft.Testing.Platform rejected the VSTest target on .NET 10; application coverage remains unverified for this change. GitHub Actions now installs the latest Node.js 26 patch and uses actions with supported JavaScript runtimes. Hosted workflow execution remains to be verified after push. No deployment was performed.

## VSTest compatibility verification

The xUnit 4.0.4 package now uses the supported xunit.v3.mtp-off variant so dotnet test continues to run through VSTest with coverlet.collector. The existing runsettings, assembly filters, report paths, and coverage gates remain unchanged. Added endpoint boundary cases verify that 64 distinct supported metrics succeed and 65 are rejected; the updated collector exposed the previously untested upper-limit branch.

The Release build passed with zero warnings or errors. The complete Run-Coverage.ps1 runner passed all 113 .NET tests and 62 dashboard tests, retaining 100% line and branch coverage across all three application assemblies and dashboard TypeScript sources. This resolves the earlier local test runner failure; GitHub Actions verification requires pushing the fix. No deployment was performed.
