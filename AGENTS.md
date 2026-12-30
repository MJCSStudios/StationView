# StationView agent instructions

These instructions apply throughout this solution. Follow the user's current request and preserve their existing work.

## Solution structure

- The solution root contains MJCS.StationView.sln, Directory.Build.props, and .editorconfig.
- Application code belongs under src/.
- MJCS.StationView.Web contains the ASP.NET Core host, endpoints, contracts, configuration, TypeScript dashboard, and static assets.
- MJCS.StationView.Models contains shared weather types, sensor definitions, and derived weather calculations.
- MJCS.StationView.Persistence owns SQLite storage and historical summaries.
- Test code and runner configuration belong under test/.
- Use the MJCS.StationView namespace hierarchy and the existing project boundaries.
- Keep each class and record in its own file. Group related types in logical folders with matching namespaces.
- Keep private workstation preferences in ignored .local/workspace.json; never copy their values into tracked files.
- Inspect the current files before changing them. This workspace may contain user changes outside a Git repository.

## Build and run

Use the .NET 10 SDK and Node.js 22 or newer with npm available on PATH.

~~~powershell
dotnet build MJCS.StationView.sln -c Release
dotnet run --project src/MJCS.StationView.Web
~~~

The web project restores its pinned TypeScript compiler and compiles Client/*.ts to wwwroot/weather-dashboard.js. TypeScript uses strict checking, a shared global script scope, and an explicit compilation order in tsconfig.json. Update that list when adding a source file. Edit TypeScript source and regenerate the bundle through the build. Bootstrap 6.0.0-alpha.1 is pinned locally. build-assets.mjs vendors its CSS and bundles its official JavaScript into wwwroot/vendor/bootstrap. Use Bootstrap 6 component APIs and classes, not Bootstrap 5 or third-party substitutes for its built-in Datepicker/Dialog. Keep all runtime UI assets local.

The Pi serves the application on port 9000. Use an isolated database when running experiments or injecting sample station uploads.

## Coding conventions

- Use braces around C# control-flow bodies, including single statements.
- Avoid tuples in C#. Use strongly typed records or classes for grouped values, or KeyValuePair<TKey, TValue> for key/value pairs.
- Use explicit variable types instead of var in C# whenever the type can be named.
- Follow .editorconfig. C# files have no trailing blank lines or final newline.
- Add XML documentation to C# types and members. Add inline comments where calculations, protocol handling, or unusual control flow need explanation.
- Keep code readable and reuse existing helpers and representations.
- Preserve existing endpoint contracts and behavior for stored historical data.
- Keep changes scoped to the request. Avoid unrelated formatting and architecture changes.

## Tests and coverage

Maintain 100% line and branch coverage for the three application assemblies and the dashboard TypeScript sources.

~~~powershell
npm --prefix test ci
powershell -File test/Run-Coverage.ps1
~~~

The runner executes release .NET tests, checks the generated Cobertura report, and runs dashboard coverage. Both suites must pass their coverage gates.

- Add behavioral tests for new functionality, failure paths, cancellation, and relevant boundary cases.
- Backend tests use temporary SQLite databases and an in-process HTTP host.
- Dashboard tests use Node's test runner and jsdom. Their coverage build maps execution to the TypeScript sources.
- Exercise the actual implementation. Preserve the existing coverage scope when extending tests.
- Resolve unreachable control flow at its source when appropriate and explain any production refactoring.
- Keep test/COVERAGE.md current when test counts or coverage results change.
- .NET reports are under TestResults/dotnet/. Dashboard reports are under TestResults/dashboard/.
- A simulated DOM does not verify visual layout. Inspect layout separately when the task calls for visual validation.

## Weather data and persistence

- The station uploads GET query fields, URL-encoded POST forms, or legacy fields appended to /data/report/.
- Successful uploads return the text success.
- Retain supported numeric measurements and valid station observation times. Use receipt time when the station timestamp is invalid.
- Preserve full numeric precision in SQLite. Format dashboard readings to at most one decimal place.
- Preserve the original reported measurements. Derive missing dew point, apparent temperature, and rain rate through the existing DerivedWeather logic.
- Calculate weekly, monthly, and yearly rainfall from database history so console power loss does not reset the dashboard totals.
- Calendar summaries use the configured station time zone. Weeks begin Sunday.
- High/low summaries carry the local dates on which the extrema occurred.
- Database schema changes must support existing databases without discarding measurements or settings.
- Sensor names and the station model are shared settings persisted in SQLite.
- Widget visibility, ordering, grid columns, and trend range are browser preferences stored locally.

## Dashboard behavior

- Outdoor measurements belong in the Outdoor group. Garage and Bedroom conditions belong in Indoor.
- Arrange widgets within their group and preserve saved ordering, visibility, and reset behavior.
- Use the available group width to adapt the Outdoor grid before text becomes cramped.
- Keep Indoor cards in their own stack, independent of Outdoor's height.
- Graphical widget trends and instruments sit to the right of their main values.
- Widget titles have measurement icons and open the corresponding series in the main history chart.
- Full View retains detailed readings, including reported battery values. Compact view omits battery cards.
- Widget trend range is independent of main chart range and defaults to 24 hours.
- Average small widget trends into time buckets while accommodating imported reading intervals and preserving meaningful reporting gaps.
- Keep all stored readings available to history queries.
- The browser polls current readings every 15 seconds and requests chart and widget history when needed.
- Preserve manual refresh feedback, reduced-motion handling, keyboard access, and touch interactions.
- Configuration is accessible from the gear icon and the modal is draggable by its header.
- Display seconds in Last reading.
- Use textContent or equivalent safe DOM APIs for custom sensor names and model values.
- When updating static assets for deployment, bump the corresponding version query in wwwroot/index.html.
- For a requested design preview, create the preview separately and wait for the user's implementation request.

## Relevant routes

- /data/report/ receives station uploads.
- /api/weather/current supplies lightweight readings, sensor names, station model, and timing.
- /api/weather/history supplies selected series and accepts hours or minutes.
- /api/weather/summary supplies calendar totals, high/low ranges, and metric keys.
- /api/weather retains the original combined snapshot.
- /api/sensor-names/{sensor} updates a custom sensor name.
- /api/settings reads and updates the station model.

## Raspberry Pi deployment

Resolve the deployment target, SSH key path, and remote root from .NET user secrets through deploy/DeploymentSettings.ps1. Keep machine addresses, usernames, local paths, station IDs, and credentials out of tracked files. The target uses Raspberry Pi OS armhf, service stationview, HTTP 9000, and optional HTTPS 9043. Preserve the existing server configuration.

- Use the established SSH key authentication.
- Inspect start.sh under the configured remote root and the running service to locate the active release. Determine its directory dynamically.
- The persistent database is data/weather.sqlite under the configured remote root. Preserve it across releases.
- For static-only changes, deploy the verified static assets and their versioned references.
- For backend changes, build compatible assemblies, retain rollback copies, and restart the service after updating the release.
- Keep SQLite outside release replacement operations. Use SQLite's online backup facilities for a live backup.
- Verify the service is active and that HTTP endpoints serve the expected API fields and static asset versions.
- Report what was tested, whether deployment was performed, and any remaining verification limits.
