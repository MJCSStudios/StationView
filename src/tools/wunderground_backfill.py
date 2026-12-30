"""Quota-limited, restartable Weather Underground outdoor-history recovery.

Runs separately from the dashboard. Only outdoor measurements are mapped, existing
values win, and source responses are cached before any database writes.
"""
from contextlib import closing
import argparse
import bisect
import datetime as dt
import json
import logging
import logging.handlers
import math
import pathlib
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

UTC = dt.timezone.utc
FIELDS = {
    "tempf": ("imperial", ("tempAvg", "temp")),
    "dewptf": ("imperial", ("dewptAvg", "dewpt")),
    "windchillf": ("imperial", ("windchillAvg", "windChill")),
    "humidity": ("", ("humidityAvg", "humidity")),
    "windspeedmph": ("imperial", ("windspeedAvg", "windSpeed")),
    "windgustmph": ("imperial", ("windgustHigh", "windgustAvg", "windGust")),
    "winddir": ("", ("winddirAvg", "winddir")),
    "baromrelin": ("imperial", ("pressureAvg", "pressureMax", "pressure")),
    "rainratein": ("imperial", ("precipRate",)),
    "dailyrainin": ("imperial", ("precipTotal",)),
    "solarradiation": ("", ("solarRadiationHigh", "solarRadiation")),
    "uv": ("", ("uvHigh", "uv")),
}


def midnight(day, zone):
    """Return the UTC timestamp of a station-local midnight, including DST."""
    return int(dt.datetime.combine(day, dt.time(), zone).timestamp())


def plan_days(connection, first, last, zone):
    """Find missing outdoor days and reporting gaps exceeding six minutes."""
    days = {}
    query = """SELECT sample_time FROM readings
               WHERE sample_time >= ? AND sample_time < ?
                 AND json_type(metrics,'$.tempf') IS NOT NULL ORDER BY sample_time"""
    for (stamp,) in connection.execute(query, (midnight(first, zone), midnight(last + dt.timedelta(days=1), zone))):
        day = dt.datetime.fromtimestamp(stamp, zone).date()
        days.setdefault(day, []).append(stamp)
    result = []
    day = first
    while day <= last:
        points = [midnight(day, zone)] + days.get(day, []) + [midnight(day + dt.timedelta(days=1), zone)]
        gaps = [b - a for a, b in zip(points, points[1:])]
        if max(gaps) > 360:
            result.append({"date": day.isoformat(), "empty": day not in days, "missing_seconds": sum(g for g in gaps if g > 360)})
        day += dt.timedelta(days=1)
    # Recover whole missing days first, then the largest partial outages.
    return sorted(result, key=lambda item: (not item["empty"], -item["missing_seconds"], item["date"]))


class State:
    """Persist every attempted API call and each completed date independently of weather data."""

    def __init__(self, path, credentials):
        self.db = sqlite3.connect(path, timeout=30)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, timestamp REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS completed(station TEXT,date TEXT,records INTEGER,inserted INTEGER,
                updated INTEGER,PRIMARY KEY(station,date));
            CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        """)
        if not self.db.execute("SELECT 1 FROM metadata WHERE key='initial-usage'").fetchone():
            used = int(credentials.get("initialUsedCalls", 0))
            if used < 0 or used > 1500:
                raise ValueError("Invalid initial quota usage")
            stamp = dt.datetime.fromisoformat(credentials["initialUsageUtc"]).timestamp()
            with self.db:
                self.db.executemany("INSERT INTO calls(timestamp) VALUES(?)", [(stamp,)] * used)
                self.db.execute("INSERT INTO metadata VALUES('initial-usage','recorded')")

    def completed(self, station, date):
        return self.db.execute("SELECT 1 FROM completed WHERE station=? AND date=?", (station, date)).fetchone() is not None

    def reserve(self, now, limit=1500):
        """Count attempts before network I/O; failures and restarts cannot reset the budget."""
        self.db.execute("BEGIN IMMEDIATE")
        count = self.db.execute("SELECT count(*) FROM calls WHERE timestamp>?", (now - 86400,)).fetchone()[0]
        if count >= limit:
            self.db.rollback()
            return False
        self.db.execute("INSERT INTO calls(timestamp) VALUES(?)", (now,))
        self.db.commit()
        return True

    def finish(self, station, date, records, inserted, updated):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO completed VALUES(?,?,?,?,?)",
                            (station, date, records, inserted, updated))

    def pause_until(self, stamp=None):
        if stamp is not None:
            with self.db:
                self.db.execute("INSERT OR REPLACE INTO metadata VALUES('pause-until',?)", (str(stamp),))
        row = self.db.execute("SELECT value FROM metadata WHERE key='pause-until'").fetchone()
        return float(row[0]) if row else 0


def map_readings(payload, station, day, zone):
    """Map documented outdoor fields only; leave room sensors and derived fields untouched."""
    observations = payload.get("observations") if isinstance(payload, dict) else None
    if not isinstance(observations, list):
        raise ValueError("Unexpected API response")
    readings = []
    for observation in observations:
        if not isinstance(observation, dict) or str(observation.get("stationID", "")).upper() != station.upper():
            raise ValueError("Response station does not match")
        stamp = observation.get("epoch")
        if not isinstance(stamp, (int, float)) or isinstance(stamp, bool) or not math.isfinite(stamp):
            continue
        stamp = int(stamp)
        if dt.datetime.fromtimestamp(stamp, zone).date() != day:
            continue
        metrics = {}
        for target, (group, candidates) in FIELDS.items():
            source = observation.get(group, {}) if group else observation
            if not isinstance(source, dict):
                continue
            for name in candidates:
                value = source.get(name)
                if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
                    metrics[target] = value
                    break
        if "tempf" in metrics:
            readings.append((stamp, metrics))
    return sorted(readings)


def import_readings(connection, readings, day, zone, received):
    """Atomically add gap observations, preserving all previously stored measurements."""
    a, b = midnight(day, zone), midnight(day + dt.timedelta(days=1), zone)
    existing = [r[0] for r in connection.execute(
        """SELECT sample_time FROM readings WHERE sample_time BETWEEN ? AND ?
           AND json_type(metrics,'$.tempf') IS NOT NULL ORDER BY sample_time""", (a - 150, b + 150))]
    inserted = updated = skipped = 0
    # Lock the writer only for this day's short import transaction.
    connection.execute("BEGIN IMMEDIATE")
    try:
        for stamp, metrics in readings:
            row = connection.execute("SELECT id,metrics FROM readings WHERE sample_time=? ORDER BY id LIMIT 1", (stamp,)).fetchone()
            if row:
                original = json.loads(row[1])
                missing = {key: value for key, value in metrics.items() if key not in original}
                if missing:
                    original.update(missing)
                    connection.execute("UPDATE readings SET metrics=? WHERE id=?", (json.dumps(original), row[0]))
                    updated += 1
                else:
                    skipped += 1
                continue
            position = bisect.bisect_left(existing, stamp)
            neighbors = existing[max(0, position - 1):position + 1]
            # Treat an existing outdoor report within half the historical five-minute
            # cadence as coverage. Never interpolate indoor values or shift timestamps.
            if any(abs(t - stamp) <= 150 for t in neighbors):
                skipped += 1
                continue
            connection.execute("INSERT INTO readings(observed,received,metrics) VALUES(?,?,?)",
                               (stamp, received, json.dumps(metrics, allow_nan=False)))
            inserted += 1
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    return inserted, updated, skipped


def fetch_day(station, date, api_key):
    """Request one full-observation day; never log the authenticated URL."""
    query = urllib.parse.urlencode({"stationId": station, "format": "json", "units": "e",
                                    "numericPrecision": "decimal", "date": date.replace("-", ""), "apiKey": api_key})
    request = urllib.request.Request("https://api.weather.com/v2/pws/history/all?" + query,
                                     headers={"User-Agent": "StationView-Backfill/1.0"})
    with urllib.request.urlopen(request, timeout=45) as response:
        body = response.read(20 * 1024 * 1024 + 1)
        if len(body) > 20 * 1024 * 1024:
            raise ValueError("Response exceeded limit")
        return json.loads(body) if body else {"observations": []}


def recover(connection, state, cache, credentials, first, last, zone, log, max_calls=1500,
            fetch=fetch_day, clock=time.time, wait=time.sleep):
    """Replay cached days, then download only uncompleted gap dates within a rolling quota."""
    now = clock()
    if state.pause_until() > now:
        return {"status": "paused", "resume_utc": state.pause_until(), "calls": 0}
    planned = plan_days(connection, first, last, zone)
    pending = [d for d in planned if not state.completed(credentials["stationId"], d["date"])]
    summary = {"status": "complete", "planned": len(planned), "pending": len(pending),
               "calls": 0, "inserted": 0, "updated": 0, "unavailable_days": 0}
    backup_done = False
    for item in pending:
        date = item["date"]
        path = cache / (credentials["stationId"] + "-" + date + ".json")
        if path.exists():
            payload = json.loads(path.read_text(encoding="utf-8"))
        else:
            if summary["calls"] >= max_calls or not state.reserve(clock()):
                summary["status"] = "quota_wait"
                break
            summary["calls"] += 1
            try:
                payload = fetch(credentials["stationId"], date, credentials["apiKey"])
            except urllib.error.HTTPError as error:
                if error.code in (204, 404):
                    payload = {"observations": []}
                else:
                    state.pause_until(clock() + (86400 if error.code in (401, 403, 429) else 3600))
                    summary["status"] = "http_" + str(error.code)
                    log("request_failed", date=date, status=error.code)
                    break
            except (OSError, ValueError):
                state.pause_until(clock() + 3600)
                summary["status"] = "request_failed"
                log("request_failed", date=date)
                break
            # Validate before caching so an error response cannot become a completed day.
            try:
                map_readings(payload, credentials["stationId"], dt.date.fromisoformat(date), zone)
            except (ValueError, TypeError, OverflowError):
                state.pause_until(clock() + 3600)
                summary["status"] = "invalid_response"
                log("invalid_response", date=date)
                break
            temporary = path.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload, allow_nan=False), encoding="utf-8")
            temporary.replace(path)
            wait(1)
        readings = map_readings(payload, credentials["stationId"], dt.date.fromisoformat(date), zone)
        if not backup_done and readings:
            backup_path = cache.parent / ("before-import-" + dt.datetime.fromtimestamp(clock(), UTC).strftime("%Y%m%dT%H%M%SZ") + ".sqlite")
            with closing(sqlite3.connect(backup_path)) as backup, backup:
                connection.backup(backup)
            backup_done = True
            log("database_backup", path=str(backup_path))
        inserted, updated, skipped = import_readings(connection, readings, dt.date.fromisoformat(date), zone, int(clock()))
        state.finish(credentials["stationId"], date, len(readings), inserted, updated)
        summary["inserted"] += inserted
        summary["updated"] += updated
        summary["unavailable_days"] += not bool(readings)
        summary["pending"] -= 1
        log("day_imported", date=date, source_records=len(readings), inserted=inserted, updated=updated, skipped=skipped)
    log("batch_finished", **summary)
    return summary


class JsonFormatter(logging.Formatter):
    """Keep maintenance logs structured without including secrets or raw exception URLs."""

    def format(self, record):
        return json.dumps({"timestamp": dt.datetime.fromtimestamp(record.created, UTC).isoformat(), **record.msg})


def main():
    """Run audit or recovery; external flock serializes timer and manual executions."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=pathlib.Path)
    parser.add_argument("--state-dir", required=True, type=pathlib.Path)
    parser.add_argument("--credentials", type=pathlib.Path)
    parser.add_argument("--start", required=True)
    parser.add_argument("--timezone", required=True)
    parser.add_argument("--max-calls", type=int, default=1500)
    parser.add_argument("--audit", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.max_calls <= 1500:
        parser.error("--max-calls must be 0 to 1500")
    zone = ZoneInfo(args.timezone)
    first, last = dt.date.fromisoformat(args.start), dt.datetime.now(zone).date() - dt.timedelta(days=1)
    with closing(sqlite3.connect(args.database, timeout=30)) as connection, connection:
        if args.audit:
            plan = plan_days(connection, first, last, zone)
            print(json.dumps({"through": str(last), "dates": len(plan), "empty": sum(d["empty"] for d in plan), "partial": sum(not d["empty"] for d in plan)}))
            return
        credentials = json.loads(args.credentials.read_text(encoding="utf-8-sig"))
        if not credentials.get("apiKey") or not str(credentials["stationId"]).isalnum():
            raise ValueError("Invalid credentials configuration")
        args.state_dir.mkdir(parents=True, exist_ok=True)
        cache = args.state_dir / "cache"
        cache.mkdir(exist_ok=True)
        log_dir = args.database.parent / "logs"
        log_dir.mkdir(exist_ok=True)
        for path in log_dir.glob("wunderground-backfill.jsonl*"):
            if path.stat().st_mtime < time.time() - 90 * 86400:
                path.unlink()
        handler = logging.handlers.TimedRotatingFileHandler(log_dir / "wunderground-backfill.jsonl",
                    when="midnight", backupCount=90, utc=True, encoding="utf-8")
        handler.setFormatter(JsonFormatter())
        logger = logging.getLogger("wunderground-backfill")
        logger.setLevel(logging.INFO)
        logger.addHandler(handler)
        def log(event, **values):
            logger.info({"event": event, **values})
        state = State(args.state_dir / "state.sqlite", credentials)
        summary = recover(connection, state, cache, credentials, first, last, zone, log, args.max_calls)
        print(json.dumps(summary))
        state.db.close()
        handler.close()


if __name__ == "__main__":
    main()
