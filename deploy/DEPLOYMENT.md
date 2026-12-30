# One-click deployment

Double-click **Deploy.cmd** in the solution root.

The launcher keeps its console open so you can review success or errors.
It builds an ARM32 Linux package, runs the existing application coverage gates,
uploads the package over SSH, and activates it on the target stored in .NET user secrets.

## Requirements

- Windows with the .NET 10 SDK, Node.js 22+, npm, tar, and OpenSSH.
- Node.js may come from a normal installation or an installed Codex primary runtime.
- An existing SSH key configured through Deployment:KeyPath in user secrets.
- The configured deployment user must have noninteractive sudo access for service management.
- The Pi's installed .NET runtime, Python 3, stationview service, and start.sh launcher.

If the SSH key is encrypted and not loaded, the console prompts for its passphrase
using ssh-add. The script does not save passwords or passphrases.

## Private target configuration

The web project declares a non-secret UserSecretsId. Deployment scripts read its
Deployment:* settings through the .NET CLI, including in Release builds.
Once configured, Deploy.cmd uses the private target without command-line arguments. No private key material is copied.

For another workstation, import a JSON object with these keys using
`dotnet user-secrets set --project src/MJCS.StationView.Web` and JSON on stdin:

~~~json
{
  "Deployment:HostName": "weather-host.example",
  "Deployment:UserName": "stationview",
  "Deployment:KeyPath": "C:/Users/your-account/.ssh/id_ed25519",
  "Deployment:RemoteRoot": "/srv/stationview",
  "Deployment:ServiceName": "stationview",
  "Deployment:BackupHost": "weather-host.example",
  "Deployment:CertificateDnsNames": "weather-host.example",
  "Deployment:ExportStations": "TESTSTATION01,TESTSTATION02",
  "Maintenance:BackfillStart": "2025-01-01",
  "Maintenance:BackfillTimeZone": "UTC"
}
~~~

Keep the input JSON outside Git. Optional overrides can live in the ignored
`.local/deployment.json` with the same flat keys. Command-line deployment target
arguments take precedence. Never put actual values in documentation or commands
saved in source control. User secrets are outside Git but are not encrypted.
Use your password manager for actual passwords and retain SSH keys in SSH storage.

`./deploy/Deploy-StationView.ps1 -ValidateOnly` checks configuration and the local
key file without connecting or deploying. `-BuildOnly` works without a target.

## Private maintenance configuration

Run `./deploy/Export-LocalConfiguration.ps1` to render private service units and
deployment.env under ignored `.local/rendered/`. Review before installing.
On a new server, install deployment.env root-owned, mode 0600, at
`/etc/stationview/deployment.env`; install rendered units rather than public
templates. Backups and certificate scripts read that file. Existing installed
services, timers, credentials, databases, and certificates are retained by normal
application deployment; this migration does not remotely replace them.

Historical jobs retain their API credentials and job JSON in protected server
files. Install the rendered backfill.env root-owned, mode 0600, at
`/etc/stationview/backfill.env` before installing the example backfill unit.
Its date and time zone come from Maintenance:* user secrets.
Use the same STATIONVIEW_BACKUP_HOST as existing backups to retain their history.
For setup/restore commands, export `/etc/stationview/deployment.env` into the
environment first (`set -a; . /etc/stationview/deployment.env; set +a`).

## What happens

1. Publish MJCS.StationView.Web in Release for linux-arm, framework dependent.
   The existing .NET runtime on the Pi is retained.
2. Run the .NET and dashboard tests with their 100% line/branch coverage gates.
3. Upload a uniquely named archive into the Pi's staging directory.
4. Create a new release folder and verify the published files and release marker.
5. Back up the launcher and live database using SQLite's online backup API.
6. Stop StationView, atomically switch the launcher's release directory, and start it.
7. Check the current-reading API and exact release marker on HTTP 9000 and,
   when the existing HTTPS configuration is present, HTTPS 9043.

If activation or health checks fail, the installer restores the previous launcher
and restarts the previous release. The failed release remains available for
inspection. Database backups are not automatically restored over live readings.

The persistent database, sensor names, location/model settings, TLS certificates,
systemd service/drop-ins, log directory, and background export jobs are retained.
No files from the local data directory are uploaded. Old releases and deployment
backups are retained; this script does not delete them.

## Locations

- Local packages: artifacts/deploy/<release-id>/
- Pi packages: /srv/stationview/staging/
- Pi releases: /srv/stationview/releases/<release-id>/
- Pi launcher/database backups: /srv/stationview/rollback/<release-id>/
- Deployment entry point: deploy/Deploy-StationView.ps1
- Remote installer: deploy/raspberry-pi/Deploy-Release.py

## Optional command-line use

Run these from the solution root:

~~~powershell
# Normal deployment, including coverage checks.
.\deploy\Deploy-StationView.ps1

# Package only. Does not connect to or change the Pi.
.\deploy\Deploy-StationView.ps1 -BuildOnly

# Deploy a build whose application tests already passed.
.\deploy\Deploy-StationView.ps1 -SkipTests

# Override the existing target or key.
.\deploy\Deploy-StationView.ps1 -HostName weather-host.example -UserName stationview -KeyPath "$env:USERPROFILE\.ssh\id_ed25519"
~~~

The double-click launcher also accepts these switches when run from a terminal:
Deploy.cmd -BuildOnly

A failed deployment returns a nonzero exit code. If SSH, sudo, prerequisites, or
packaging fail before activation, the existing service is left untouched.

## Validation

The installer has seven isolated tests covering successful activation, preservation
of settings/ports and database contents, failed-startup rollback, unexpected
active directories, unsafe archive paths, symbolic links, and HTTPS checks using
localhost with the private CA. Six additional configuration tests cover user-secrets
loading, local overrides, redacted errors, target/key validation, and export allowlists.

~~~bash
python3 -m unittest discover -s test/tools -p test_deployment.py -v
~~~
