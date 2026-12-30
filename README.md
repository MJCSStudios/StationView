# StationView

An ASP.NET Core dashboard for Ambient Weather stations. The console pushes readings over your LAN. The app stores supported measurements in SQLite and shows the latest conditions and up to one year of charts. Ranges longer than seven days display the latest reading from each time bucket. SQLite retains all stored readings.

## Screenshots

Captured from a running Ambient Weather WS-2902 installation. Available readings depend on the station and connected sensors.

**Dashboard** — outdoor instruments, indoor sensor trends, rainfall totals, the detailed Full View panel, and the seven-day forecast.

![StationView dashboard showing live outdoor and indoor readings above the seven-day forecast](docs/screenshots/dashboard.png)

**History** — charted readings with the optional data table expanded.

![History chart of temperature and dew point above the data table summary](docs/screenshots/history.png)

**Configuration** — display, station, widget, and sensor-name settings. The coordinates shown are an example (Los Angeles International Airport).

![Configuration window with display switches and station settings](docs/screenshots/configuration.png)

### Mobile

| Current conditions | Forecast | Configuration |
| --- | --- | --- |
| <img src="docs/screenshots/mobile-dashboard.png" width="260" alt="Current conditions on a phone"> | <img src="docs/screenshots/mobile-forecast.png" width="260" alt="Seven-day forecast on a phone"> | <img src="docs/screenshots/mobile-configuration.png" width="260" alt="Configuration window on a phone"> |

## Requirements

- .NET 10 SDK
- Node.js 26 or newer with npm
- Python 3.10 or newer for the optional historical-data and deployment maintenance tools

## Clean checkout

After cloning, run these commands from the solution root:

~~~powershell
npm --prefix src/MJCS.StationView.Web ci
npm --prefix test ci
dotnet build MJCS.StationView.sln -c Release
powershell -NoProfile -File test/Run-Coverage.ps1
~~~

Run the optional maintenance suite on Linux (including the Pi), using Python 3.10 or newer:

~~~sh
python3 -m unittest discover -s test/tools -v
~~~

The deployment tests exercise POSIX paths and file permissions. They run separately from the application tests in CI.

The build regenerates the dashboard bundle and locally hosted vendor assets. No database or API credentials are needed to build or test. The application creates an empty SQLite database when first run.

GitHub Actions runs the application coverage gates on Windows and the maintenance tests on Linux for pushes to main and pull requests. Coverage reports are attached to each workflow run.

## Run on Windows

Install the .NET 10 SDK and Node.js 26 or newer with npm, then run from PowerShell in this folder.

```powershell
dotnet run --project src/MJCS.StationView.Web
```

Open the loopback URL printed by ASP.NET Core (typically http://localhost:5000).

## Solution and tests

See the [coverage guide](test/COVERAGE.md) for the latest results and report locations.

Open `MJCS.StationView.sln` in Visual Studio. Application projects are under `src/`. All test sources and test-runner configuration are under `test/`.

Run the .NET unit and integration tests with coverage for the web, model, and persistence assemblies. The tests use temporary SQLite databases.

```powershell
dotnet test MJCS.StationView.sln -c Release --settings test/coverage.runsettings --collect "XPlat Code Coverage" --results-directory TestResults/dotnet
```

Coverlet writes Cobertura and OpenCover XML reports under `TestResults/dotnet/<run-id>/`. The report excludes compiler-generated source under `obj/`.

Run the dashboard tests with Node.js 26 or newer after the .NET build or test command has restored the TypeScript compiler.

```powershell
cd test
npm ci
npm run coverage
```

The dashboard coverage report maps execution to the original TypeScript files. Open `TestResults/dashboard/index.html` for the HTML report or use `TestResults/dashboard/cobertura-coverage.xml` in CI. For a run without coverage, use `npm test`.
Dashboard source is in `src/MJCS.StationView.Web/Client`. The web project's build restores the pinned TypeScript compiler through npm and compiles the strict TypeScript sources to `wwwroot/weather-dashboard.js`. The publish output contains the browser script and does not require Node.js on the Pi at runtime.

## Run on Raspberry Pi

Copy this source folder to your Pi, excluding `bin`, `obj`, and any local test database. Install the [.NET 10 SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0) for your Raspberry Pi OS architecture and Node.js with npm on the build machine, then run from the copied folder.

```sh
dotnet publish src/MJCS.StationView.Web -c Release -o publish
cd publish
Weather__StationIp=192.0.2.20 dotnet MJCS.StationView.Web.dll --urls http://0.0.0.0:9000
```

The station IP filter is optional. Update it if the console's IP changes. For continuous collection, use this launch command in a systemd service with the published folder as its working directory and a non-root account with write access to the database directory. Keep port 9000 on your trusted LAN.

## Set up weather station data forwarding

The station console sends readings directly to StationView over your LAN:

```text
Outdoor / indoor sensors -> Weather station console -> HTTP port 9000 -> StationView -> SQLite
```

These steps use the console's **Customized** service with the **AmbientWeather** protocol, as used by the WS-2902 installation shown above. Menu names and local configuration access vary by console model and firmware. A console must support custom-server uploads in this format; StationView does not poll AmbientWeather.net for live readings.

### 1. Make the receiver reachable

Keep the StationView host running on the same reachable LAN as the console. Reserve addresses for both devices in your router's DHCP settings. In the examples below, replace `192.0.2.10` with the StationView host's LAN address and `192.0.2.20` with the console's address.

For a Windows host, run from the solution root:

```powershell
dotnet run --project src/MJCS.StationView.Web --no-launch-profile -- --urls http://0.0.0.0:9000
```

For a Pi, use the port 9000 launch command in [Run on Raspberry Pi](#run-on-raspberry-pi), or the [deployment guide](deploy/DEPLOYMENT.md) for a persistent service. The normal Windows development URL on `localhost:5000` only accepts local connections; the console needs a listener reachable over the LAN.

Open `http://192.0.2.10:9000/` from another device on the LAN before configuring the console. If needed, allow inbound TCP port 9000 through the host firewall for your trusted LAN. The upload receiver belongs on your local network; router Internet port forwarding is unnecessary.

### 2. Configure the console's Customized service

Find the console's address in its network settings or your router's client list. For consoles with the local web interface, open `http://CONSOLE_IP/weatherServices.html` in a browser on the LAN. For other firmware, use the model's supported configuration interface to locate its custom-server settings.

In **Customized**, enter the following, then select **Save**:

| Field | Value | Notes |
| --- | --- | --- |
| Customized | Enable | Enables forwarding to StationView. |
| Protocol Type Same As | AmbientWeather | Must match the receiver's supported fields. |
| Server IP / Hostname | `192.0.2.10` | StationView host, not the console; omit `http://`, path, and port. Use a LAN IP if the console cannot resolve local hostnames. |
| Path | `/data/report/` | Include the leading and trailing slashes. |
| Port | `9000` | Must match the app's HTTP listener. |
| Upload Interval | `60` seconds | Match the app's expected interval below. |

StationView does not require a cloud API key, Weather Underground station ID, or passkey for this receiver. It accepts GET query fields, URL-encoded POST forms, and older firmware that appends fields directly after the path. Only supported numeric sensor measurements are stored.

Keep the console's upload destination on HTTP port 9000 even when you browse the dashboard over HTTPS port 9043. The dashboard's HTTPS address is a separate listener; the console must support HTTPS before it can upload there.

### 3. Match the application's station settings

The default expected interval is 60 seconds. If you choose another interval, set `Weather__UploadIntervalSeconds` in the app's launch environment. Set `Weather__TimeZone` to the station's IANA time zone so calendar rainfall totals and daily summaries use the correct local dates. These settings take effect when the app starts; restart a running service after changing its environment.

For example, set these before the Windows launch command above:

```powershell
$env:Weather__UploadIntervalSeconds = '60'
$env:Weather__TimeZone = 'America/Los_Angeles'
# Optional: accept uploads only from this console's source IP.
$env:Weather__StationIp = '192.0.2.20'
```

`Weather__StationIp` is the console's IP, not the StationView host's IP. Leave it unset during initial troubleshooting, then optionally enable it once forwarding works. If the console address changes, update the filter and restart the app. On the Pi, configure the equivalent environment variables in the service's launch environment.

### 4. Verify readings arrive

Open `http://192.0.2.10:9000/` and wait one or two upload intervals. **Last reading** should advance and the available sensor cards should populate. The browser polls every 15 seconds; use the refresh button for an immediate check. The dashboard marks readings stale after three expected upload intervals.

You can inspect the latest stored reading without inserting test data:

```powershell
Invoke-RestMethod 'http://192.0.2.10:9000/api/weather/current'
```

Successful station uploads receive HTTP 200 with the text `success`. For an independent receiver test, use [Send a sample upload](#send-a-sample-upload) against an isolated local database. A sample validates the receiver, but only advancing console readings confirm the station's forwarding setup. History begins with accepted uploads; the custom service does not recover older console readings.

### Troubleshooting forwarding

| Symptom | Check |
| --- | --- |
| Dashboard cannot be opened from another LAN device | Confirm the host is running, the LAN address and port are correct, the listener uses `0.0.0.0:9000`, and the host firewall permits LAN access. |
| Dashboard loads, but no station readings arrive | Confirm Customized is enabled and saved, the destination is the host's address, the protocol is AmbientWeather, and the path is `/data/report/`. Check for guest Wi-Fi or client isolation blocking communication between devices. |
| Upload returns HTTP 403 | The connection's source address does not match `Weather__StationIp`. Check the console's current address and restart after correcting the filter. |
| Upload returns HTTP 400 | No recognized numeric measurements were received. Check the selected protocol and consult the app logs. Opening the upload path without measurements also returns 400. |
| Upload returns HTTP 415 | POST uploads must use a URL-encoded form rather than JSON. Check the console's protocol setting. |
| Readings become stale | Check console power/Wi-Fi, the saved destination after address changes, and that the expected interval matches the console's actual upload interval. |
| Observation times or daily totals look wrong | Check the console clock and `Weather__TimeZone`. Invalid station timestamps fall back to the server's receipt time. |

See [Local structured logs](#local-structured-logs) for log locations and diagnostic settings.

## Storage

The local development profile uses the repository's `data/weather.sqlite`. The published app defaults to `data/weather.sqlite` relative to its content root. Set `Weather__Database` to an absolute path if you want to keep the database outside the release folder. For a backup while the app is running, use SQLite's online backup command. For a filesystem copy, stop the app first and copy the database directory. The receiver uses station UTC timestamps when valid and server receipt times otherwise. Historical readings start with the first accepted upload.

The receiver supports the documented AmbientWeather query fields, URL-encoded POSTs, and firmware that appends fields directly after the configured path. See the [Ambient Weather protocol](https://ambientweather.com/support/aw-misc).

## Dashboard requests

The browser polls `/api/weather/current` for the latest reading. It requests selected series from `/api/weather/history?metrics=tempf,feelslike,dewptf&hours=24` when the selection changes, on manual refresh, or when a new sample arrives. Use `minutes` for short ranges. Widget trends request their own series and range. The browser loads calendar totals and available measurement keys independently from `/api/weather/summary`.

The original `/api/weather` endpoint still returns the combined snapshot for existing clients.

## Send a sample upload

Before setting the station IP filter, you can send a sample to a local instance from a second terminal. Use a separate database if you want to keep sample data out of your history.

```sh
curl "http://localhost:5000/data/report/?dateutc=now&tempf=68.4&humidity=57&windspeedmph=3.2&dailyrainin=0"
```

A successful upload returns `success` and appears on the dashboard after its next refresh.

The Rainfall widget's week, month, and year values are calculated from recorded daily rainfall. Calendar periods use Pacific time by default, with weeks beginning Sunday. Set Weather__TimeZone to the console's IANA time zone if it differs.

## Local structured logs

StationView uses NLog to write one compact JSON event per line to 'logs/stationview-YYYYMMDD.jsonl' beside the SQLite database. With the default database path, this is 'data/logs/'. For example, a server installed under /srv/stationview uses /srv/stationview/data/logs/ so logs survive application release updates. Logs and JSONL files are excluded from Git.

Files roll daily and whenever they reach 10 MB. Rolled files expire after 90 days, with cleanup when NLog opens or rolls a file. No cleanup runs while the application is stopped. The host flushes and disposes its logger on normal shutdown. Console output is also structured JSON.

The default level is Information. Successful uploads record measurement counts and observation/receipt times. Rejected uploads, invalid station clocks, configuration changes, database failures, request exceptions, HTTP errors, and requests taking at least one second are logged. Routine successful requests and summary rebuilds use Debug to avoid filling logs with dashboard polling. Request events include a correlation ID and a route template. Raw request paths, queries, form bodies, passkeys, and sensor-name text are not intentionally recorded.

Override the directory with the 'Logging__Directory' environment variable. To investigate routine requests temporarily, set 'Logging__LogLevel__Default=Debug'. Settings apply at startup. Restore Information afterward.

The condition logo also supports lightning. A fresh reading with a positive 'lightning_time' Unix timestamp in the previous 30 minutes selects the lightning icon before rain or wind. Future timestamps, stale uploads, and daily strike totals alone cannot trigger it. This requires a station with a lightning sensor. Supported uploads retain 'lightning_time', 'lightning_day', and 'lightning_distance' without changing their precision.

## Location and day/night logos

In Configuration, enter latitude and longitude or choose **Use browser location**, review the coordinates, then **Save location**. The browser device might be away from the station. Both coordinates are shared settings stored in SQLite; clearing both removes them. Latitude is north-positive and longitude is east-positive.

Browser geolocation is requested only when the button is pressed and requires location permission and a secure browser context (HTTPS or localhost). Browsers generally block it on the Pi's plain HTTP LAN address. Manual coordinate entry works there.

StationView calculates solar daylight locally using the [NOAA approximate solar position equations](https://gml.noaa.gov/grad/solcalc/solareqns.PDF), including the conventional horizon correction and polar day/night. No location, geocoding, or weather API is called. Saved coordinates determine the sun/moon phase even in low daytime light. Without coordinates, sunlight supports daytime but darkness stays ambiguous. Missing or stale station readings retain the neutral logo. Day/night variants are available for rain, wind, and lightning; the favicon is unchanged.

The header shows a schematic moon-phase icon beside StationView. Its hover and accessible labels include the phase name and approximate illuminated percentage. The local calculation uses the mean synodic month and the [January 6, 2000 reference new moon](https://eclipse.gsfc.nasa.gov/phase/phases1901.html). It is a calendar approximation rather than an exact ephemeris, and does not make network calls. It updates with refresh attempts even when the station is unavailable.

## HTTPS on the Raspberry Pi

The dashboard is available at your configured host on HTTPS port 9043 (for example, **https://weather-host.example:9043/**). HTTP port 9000 remains enabled for station uploads. Do not change the station's upload port to 9043 unless its firmware supports HTTPS.

The Pi uses a private local CA, with its signing key readable only by root under /etc/stationview/pki/. Server certificate/key files are under /etc/stationview/tls/ outside release directories. The stationview service's systemd drop-in configures Kestrel HTTPS directly, so other web services and ports are unaffected. No reverse proxy is required. See [Kestrel certificate endpoint configuration](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/kestrel/endpoints?view=aspnetcore-10.0).

To reproduce the setup, copy deploy/raspberry-pi/Enable-Https.sh and Renew-Certificate.sh to the Pi, change to their directory, and run:

~~~sh
sudo sh ./Enable-Https.sh
~~~

The setup validates HTTPS with the CA before completing and rolls back endpoint configuration if startup fails. It leaves the existing launcher and persistent SQLite database in place.

The server certificate lasts one year. The enabled stationview-certificate.timer checks daily and renews when fewer than 30 days remain, then restarts StationView to load it. The CA lasts ten years; replace and re-trust it before it expires. Current LAN IP addresses are included when issuing a certificate. After a Pi IP change, the hostname still works; force renewal to add the new IP.

~~~sh
sudo /usr/local/sbin/stationview-renew-certificate --force
systemctl list-timers stationview-certificate.timer
sudo journalctl -u stationview-certificate.service
~~~

Each device needs the public CA certificate trusted separately. Transfer /srv/stationview/stationview-local-ca.crt over SSH, and compare its SHA-256 fingerprint with output from this command before importing:

~~~sh
openssl x509 -in /srv/stationview/stationview-local-ca.crt -noout -fingerprint -sha256
~~~

On Windows, the checked trust helper imports only that public certificate into the current user's Trusted Root store:

~~~powershell
./deploy/raspberry-pi/Trust-LocalCertificate.ps1 -CertificatePath ./data/stationview-local-ca.crt -ExpectedSha256 '<fingerprint from SSH>'
~~~

The helper checks the fingerprint, validity, and CA constraint before changing trust. The current development PC's CA thumbprint is A5010FDFA65EB636EF53052AC6A2F597C315E31B. Never transfer the CA private key to clients.

To disable HTTPS, remove only /etc/systemd/system/stationview.service.d/https.conf, disable stationview-certificate.timer, run sudo systemctl daemon-reload, and restart stationview. To remove trust from this Windows account:

~~~powershell
Remove-Item Cert:\CurrentUser\Root\A5010FDFA65EB636EF53052AC6A2F597C315E31B
~~~

## Locally hosted Bootstrap 6

The UI uses Bootstrap 6.0.0-alpha.1, pinned in the web project's package.json and package-lock.json. The official Bootstrap Datepicker and Dialog components power the history calendar and Configuration dialog. Buttons, form controls, cards, tables, checkboxes, and the moon tooltip use Bootstrap components and styling. Existing modal dragging, widget order/visibility, date restrictions, and chart behavior remain part of StationView.

No CDN files are referenced. build-assets.mjs copies Bootstrap CSS and licenses into wwwroot/vendor/bootstrap and bundles Bootstrap's official ES module distribution into a local browser global for the existing TypeScript dashboard. Floating UI and Vanilla Calendar Pro are contained in Bootstrap's official bundle. The build uses pinned esbuild and produces the same self-hosted assets for development and publishing. Generated vendor files are ignored by Git and rebuilt during dotnet build/publish or npm run build.

The Bootstrap picker receives the database date catalog using its dateMin/dateMax and vcpOptions enableDates allow-list. Missing days inside the date range stay disabled, and the application validates selected dates again before requesting table data. The calendar is recreated when opened so newly available dates are included. Vendor code remains outside application coverage, while browser integration tests load and exercise the actual local Bootstrap bundle.

Configuration's **Show data table** switch controls the entire history data-table section. It is hidden by default and the browser remembers an explicit opt-in. Hiding it collapses the section and cancels pending table requests; showing it leaves it collapsed until opened.

The history date picker displays two months together using Bootstrap 6's displayMonthsCount option. The native component arranges them side by side on larger screens and stacks them at narrow widths; database-backed date restrictions still apply.

## Weather Underground historical recovery

The standalone backfill tool checks missing outdoor-history dates, preserves existing and indoor readings, caches source responses, and enforces a persistent 1,500-request rolling daily budget. See [the backfill guide](deploy/WUNDERGROUND-BACKFILL.md) for operation, credentials, backups, logs, and tests.

## One-click deployment

Double-click **Deploy.cmd** to build, test, and deploy to the target in your local user secrets. It preserves the persistent database and HTTPS settings, retains rollback copies, and automatically restores the previous release if health checks fail. See [the deployment guide](deploy/DEPLOYMENT.md) for prerequisites and optional switches.

### Seven-day forecast

The National Weather Service outlook uses the station coordinates configured in the modal. It appears between current conditions and History. **Show forecast** defaults to enabled and is saved per browser. The server sends configured coordinates to api.weather.gov; no API key is needed.

A background worker checks every minute and downloads successful forecasts no more than once per hour (a grid lookup and forecast request per feed). Responses are stored atomically in SQLite settings under a coordinate-specific forecast key. Browser refreshes read only `/api/forecast`; they do not trigger provider downloads. Clearing/changing the location never displays another location's cached forecast.

If requests fail, the last successful forecast remains visible with its retrieval time and a cached indicator. Retries back off at 5, 10, 20, 40, then 60 minutes. Expired periods are omitted. No cached forecast, exhausted periods, or missing station coordinates produce an explanatory empty state without interrupting live station readings. Browser connection failures retain its last received forecast and show an offline message. Restarting the app reuses fresh persisted forecasts.

The forecast header switches between **7-day** and **Hourly**. Hourly periods are shown seven at a time with Earlier/Later controls through the available provider horizon. Time labels use the station/provider local time, and the chosen view is saved in the browser. Both feeds refresh independently once per hour and retain their own last successful responses. The hourly cache-only route is /api/forecast/hourly.

## Backblaze backups

Optional hourly encrypted backups use Restic with a Backblaze B2 S3-compatible bucket. See [setup, retention, and restore instructions](deploy/backblaze/README.md). Enter credentials through the interactive setup; never add bucket keys, encryption passwords, databases, certificates, or SSH keys to Git.

## Preparing a GitHub repository

Source, lockfiles, tests, documentation, and deployment templates belong in Git. Local data, secrets, logs, coverage reports, dependencies, build outputs, and generated browser/vendor bundles are ignored. Deployment examples use synthetic addresses and hostnames. Store actual target settings in .NET user secrets or ignored .local configuration; see deploy/DEPLOYMENT.md.

Review the staged files before committing. Create an empty GitHub repository, then add its URL as the origin remote and push main. Publishing does not deploy the application or upload your weather database. This project is distributed under the [MIT license](LICENSE).
