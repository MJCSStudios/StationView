# Weather Underground historical backfill

src/tools/wunderground_backfill.py is a standalone Python 3.9+ maintenance tool.
It uses only the standard library and runs independently of the web application.
On Windows, Python also needs the tzdata package; Raspberry Pi OS supplies the
system time-zone database.

The importer audits outdoor temperature coverage from the required --start date
through the last completed day in the required --timezone calendar. Dates with no outdoor data or
reporting gaps longer than six minutes are requested from the official
/v2/pws/history/all endpoint, one date per request. This endpoint returns
five-minute observations, not the station's original one-minute uploads.
Multi-day hourly requests would reduce detail and are intentionally not used.

## Safety and quota

- The limit is **1,500 requests in a rolling 24 hours**, conservatively applied
  instead of assuming the provider's daily reset time. The initial one request
  already used is reserved in the persistent quota ledger.
- Each attempt is recorded **before** HTTP I/O. Failed requests count too.
  The ledger survives restarts; --max-calls additionally caps an individual run.
- Calls made by other tools are not automatically visible to this ledger.
- Validated responses are cached before import. Completed dates are checkpointed.
  Re-running does not download completed dates or duplicate existing observations.
- Existing values always win. Exact timestamp matches may gain missing outdoor
  fields; a nearby existing outdoor report within 150 seconds prevents a duplicate.
- Only outdoor fields are mapped. Indoor, garage, bedroom, battery measurements,
  settings, and sensor names are preserved. Indoor history cannot be recovered
  from Weather Underground.
- Full source numeric precision is retained. Source responses remain cached,
  including fields not mapped into the dashboard.
- SQLite online backup runs before the first nonempty import of each batch.
  Each day's writes are committed in a short separate transaction.
- Authentication, quota errors, and invalid responses stop the batch. They do not
  produce completed dates or expose the API key in logs. Empty/404 dates are
  recorded as unavailable rather than inventing observations.

## Raspberry Pi installation

The installed one-shot systemd unit is wunderground-backfill.service, defined in
deploy/wunderground-backfill.service. It uses flock to serialize runs.
It does not restart the StationView web service and does not install a recurring
timer. All historical dates currently fit within the daily quota.

The following are generic example paths. Render service units with the configured
remote root as described in DEPLOYMENT.md. Configure /etc/stationview/backfill.env
with BACKFILL_START and BACKFILL_TIMEZONE before installing the template.

Persistent paths:

- Weather database: /srv/stationview/data/weather.sqlite
- Protected credentials: /srv/stationview/data/wunderground/credentials.json
- Quota ledger/checkpoints: /srv/stationview/data/wunderground/state.sqlite
- Raw response cache: /srv/stationview/data/wunderground/cache/
- Online backups: /srv/stationview/data/wunderground/before-import-*.sqlite
- Structured maintenance logs: /srv/stationview/data/logs/wunderground-backfill.jsonl

Credentials contain apiKey, stationId, initialUsedCalls, and initialUsageUtc
(ISO 8601 UTC). Keep the containing directory mode 0700 and the credentials file
mode 0600. Local credentials belong under the ignored data/ directory.
Never commit or print them.

Logs rotate daily and retain 90 days. Authenticated URLs and raw HTTP exception
messages are never logged.

~~~bash
# Resume any uncompleted dates using the cache and persistent quota ledger.
sudo systemctl start --no-block wunderground-backfill.service
systemctl status wunderground-backfill.service
tail -n 5 /srv/stationview/data/logs/wunderground-backfill.jsonl

# Inspect remaining database gaps without using an API call.
python3 /srv/stationview/src/tools/wunderground_backfill.py \
  --database /srv/stationview/data/weather.sqlite \
  --state-dir /srv/stationview/data/wunderground --start 2025-01-01 --timezone UTC --audit
~~~

An audit may still show reporting gaps on completed dates when Weather Underground
has no observations for those times. Completion means every planned date was
checked, not that missing source measurements were reconstructed.

## Tests

Run from the solution root on a machine with the IANA time-zone database:

~~~bash
python3 -m unittest discover -s test/tools -v
~~~

The 13 tests use temporary SQLite databases, injected API responses, and no network.
They cover precision, outdoor-only mapping, preservation of existing and indoor
measurements, duplicate prevention, source cadence, quota exhaustion and reset,
restart checkpoints, cached recovery, backups, empty responses, invalid payloads,
HTTP errors, and daylight-saving boundaries. These maintenance tests are separate
from the existing .NET/TypeScript application coverage gates.
