# Station CSV export jobs

Full-detail exports run independently of StationView and never import into
weather.sqlite. Station IDs, date ranges, and discovery flags belong in protected
job.json on the server. Use synthetic IDs in examples and tests.

The API's daily-summary endpoint inventories available dates in ranges of up to 31 days. The exporter then requests history/all for each available date, retaining every returned field at the provider's native historical detail (commonly five minutes). It does not substitute hourly or daily summaries for observation rows.

## Files for review

The Windows scheduled task StationView-WundergroundCsvSync checks the Pi every 15 minutes while the current user is logged in. It copies progress and CSVs into: `data/wunderground-exports/ (relative to the repository root)`

Incomplete exports are explicitly named STATION-observations.partial.csv.
Completed files are named STATION-observations.csv. Consult status.json for coverage, requested limits, actual first/last observations, and completion.
Initial inventory may take several minutes before any CSV is produced.

The sync job requires the SSH target/key and Deployment:ExportStations allowlist from user secrets.  When Windows is unavailable, downloading continues on the Pi; synchronization resumes after Windows is available and the user signs in.  The local sync task removes itself when both completed CSVs have been copied.

## Pi automation

- Unit: stationview-wunderground-export.service
- Timer: stationview-wunderground-export.timer; the template checks every half hour.
- Cache, progress, config and CSVs: /srv/stationview/data/wunderground-export/
- Logs: /srv/stationview/data/logs/wunderground-export.jsonl (90-day retention).
- Shared quota ledger: /srv/stationview/data/wunderground/state.sqlite.

All attempts, including failures and the earlier backfill, share the same 1,500-request rolling 24-hour limit. Completed source responses are cached, so restarts do not repeat successful requests. Empty days are not filled with zeroes.  The timer disables itself when the exporter writes complete.flag. While paused for quota, existing CSVs are retained instead of being rewritten on each retry.

To inspect:
~~~bash
systemctl status stationview-wunderground-export.service
cat /srv/stationview/data/wunderground-export/status.json
~~~

## CSV interpretation

Files are UTF-8 with BOM for convenient opening in Excel. The first columns identify the source date and imperial units. Nested API fields are flattened without losing names, for example imperial.tempAvg and imperial.precipTotal. Local and UTC timestamp strings, time-zone names, Unix epochs, source quality flags and coordinates are preserved when supplied. Missing values remain blank and numeric precision is preserved. Units are Fahrenheit, mph, inHg, inches, inches/hour, percent humidity, W/m² solar radiation, and the unitless UV index, as appropriate to each source field. Each returned observation remains a row; no interpolation or indoor measurements are added.

Official field definitions:
https://www.wunderground.com/pws-api/observations/historical

## Tests

Run python3 -m unittest discover -s test/tools -v from the solution root. The eight exporter tests check inclusive dates, nested fields, CSV precision, blanks versus zero, wrong-station rejection, cached recovery, quota deferral, and HTTP failures. They run without API calls, separately from the application's.NET and TypeScript coverage gates.
