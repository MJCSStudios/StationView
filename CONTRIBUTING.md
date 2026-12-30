# Contributing to StationView

Bug reports, documentation fixes, and focused improvements are welcome. For a substantial feature or architecture change, open an issue first to discuss the approach.

For suspected vulnerabilities or sensitive privacy issues, follow [SECURITY.md](SECURITY.md) instead of posting details publicly.

## Development setup

Install the .NET 10 SDK and Node.js 26 or newer with npm. The optional maintenance tests also require Python 3.10 or newer and a Linux environment.

Fork and clone the repository, then create a branch for your change. From the solution root, run:

```powershell
npm --prefix src/MJCS.StationView.Web ci
npm --prefix test ci
dotnet build MJCS.StationView.sln -c Release
powershell -NoProfile -File test/Run-Coverage.ps1
```

Run the application locally with:

```powershell
dotnet run --project src/MJCS.StationView.Web
```

Use the loopback URL printed by the application. Builds and automated application tests do not need a weather station, production database, or API credentials. Use temporary databases and synthetic readings for experiments.

See the [README](README.md) for station setup and deployment, and [AGENTS.md](AGENTS.md) for the project structure and detailed conventions.

## Code and documentation

- Keep each change focused. Avoid unrelated formatting or dependency updates.
- Follow `.editorconfig` and existing project boundaries under `src/` and `test/`.
- Use explicit C# variable types whenever the type can be named, braces around control-flow bodies, and separate files for classes and records. Maintain XML documentation for C# types and members.
- Edit dashboard TypeScript in `src/MJCS.StationView.Web/Client`. Build to regenerate browser assets; do not edit generated bundles or vendor files. Update the TypeScript compilation list when adding a source file.
- Preserve existing API contracts, stored measurements, and settings. Explain database compatibility and migration effects when applicable.
- Keep UI assets locally hosted and preserve keyboard access, touch interactions, reduced motion, and saved dashboard preferences.
- Update documentation when behavior, configuration, or setup changes.

## Validation

Add behavioral tests for changed functionality, including relevant failure paths and boundary cases. Maintain the existing 100% line and branch coverage gates for the three application assemblies and dashboard TypeScript. Run the coverage command above before submitting application changes; see [test/COVERAGE.md](test/COVERAGE.md) for reports and details.

For maintenance or deployment-tool changes, also run the Python suite on Linux:

```sh
python3 -m unittest discover -s test/tools -v
```

For UI changes, include sanitized screenshots and describe checks on affected screen sizes and keyboard interactions. Automated DOM tests do not establish visual correctness.

For documentation-only changes, check wording, commands, and links; a local application build or deployment is unnecessary. State which checks you ran and any remaining limitations. Update the coverage guide when test counts or coverage results change.

## Keep contributions safe to share

Review `git status` and `git diff --cached` before committing. Exclude databases, real station readings, exact locations, credentials, private keys, certificates with private material, local configuration, deployment targets, logs, and build or coverage output. Use synthetic addresses and readings in examples and screenshots. Ignore rules do not protect files already tracked by Git.

Do not run tests against a live station database or deploy to someone else's installation. Deployment is a separate maintainer action.

Only submit material you have the right to share. Preserve existing attribution and license notices. Contributions are provided under the project's [MIT license](LICENSE). Review and understand any AI-assisted material and verify its behavior and references before submitting it.

## Pull requests

1. Push your focused branch to your fork and open a pull request against `MJCSStudios/StationView` on `main`.
2. Explain the problem, resulting behavior, related issue if available, and compatibility or migration considerations.
3. List validation performed and include screenshots for visible changes. Use a draft while work is incomplete.
4. Respond constructively to review and update the same branch with follow-up changes.

Allow the configured GitHub checks to complete. Do not include release tags, published artifacts, or a production deployment in an ordinary contribution.
