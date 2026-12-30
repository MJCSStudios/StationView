"""Export complete PWS observation archives without touching the weather database."""
import argparse
import csv
import datetime as dt
import itertools
import json
import logging
import logging.handlers
import pathlib
import time
import urllib.error
import urllib.parse
import urllib.request

from wunderground_backfill import JsonFormatter, State


class Deferred(Exception):
    """Stop this batch safely until quota or a transient failure clears."""


def blocks(first, last, reverse=False):
    """Partition inclusive calendar dates into supported ranges of at most 31 days."""
    result = []
    while first <= last:
        end = min(last, first + dt.timedelta(days=30))
        result.append((first, end))
        first = end + dt.timedelta(days=1)
    return list(reversed(result)) if reverse else result


def observations(payload, station):
    """Reject wrong-station or error responses before caching or exporting them."""
    rows = payload.get("observations") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise ValueError("Unexpected observations response")
    for row in rows:
        if not isinstance(row, dict) or row.get("stationID", "").upper() != station:
            raise ValueError("Unexpected response station")
    return rows


def flatten(value, prefix=""):
    """Preserve every nested source field; missing values remain blank in CSV."""
    result = {}
    for key, item in value.items():
        name = prefix + key
        if isinstance(item, dict):
            result.update(flatten(item, name + "."))
        else:
            result[name] = json.dumps(item) if isinstance(item, list) else item
    return result


def atomic_json(path, value):
    """Replace only completed JSON files so interrupted requests are retried safely."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def write_csv(root, station, dates, inventory_complete, log):
    """Stream cached observations into a reviewable CSV, retaining source precision."""
    paths = [(date, root / "cache" / station / "all" / (date + ".json")) for date in dates]
    ready = [(day, path) for day, path in paths if path.exists()]
    complete = inventory_complete and len(ready) == len(paths)
    fields = set()
    count = 0
    first = last = None
    unavailable = []
    for day, path in ready:
        rows = observations(json.loads(path.read_text(encoding="utf-8")), station)
        if not rows:
            unavailable.append(day)
        for row in rows:
            fields.update(flatten(row))
            count += 1
            timestamp = row.get("obsTimeLocal")
            if timestamp:
                first = min(first, timestamp) if first else timestamp
                last = max(last, timestamp) if last else timestamp
    preferred = ["stationID", "obsTimeLocal", "obsTimeUtc", "epoch", "tz", "lat", "lon"]
    columns = ["sourceDate", "units"] + [key for key in preferred if key in fields] + sorted(fields.difference(preferred))
    suffix = "" if complete else ".partial"
    destination = root / (station + "-observations" + suffix + ".csv")
    temporary = destination.with_suffix(".tmp")
    with temporary.open("w", newline="", encoding="utf-8-sig") as output:
        writer = csv.DictWriter(output, fieldnames=columns)
        writer.writeheader()
        for day, path in ready:
            rows = observations(json.loads(path.read_text(encoding="utf-8")), station)
            for row in rows:
                writer.writerow({"sourceDate": day, "units": "imperial", **flatten(row)})
    temporary.replace(destination)
    if complete:
        partial = root / (station + "-observations.partial.csv")
        partial.unlink(missing_ok=True)
    result = dict(station=station, complete=complete, file=destination.name, rows=count,
                  downloaded_dates=len(ready), available_dates=len(dates),
                  first_observation=first, last_observation=last,
                  empty_full_detail_dates=unavailable, fields=columns)
    log("csv_exported", station=station, rows=count, complete=complete)
    return result


class Exporter:
    """Share the existing rolling quota ledger and persist resumable source caches."""

    def __init__(self, root, state, credentials, log, max_calls=1500):
        self.root, self.state, self.credentials, self.log = root, state, credentials, log
        self.max_calls, self.calls = max_calls, 0
        self.progress = {"status": "running", "calls_this_batch": 0, "stations": []}

    def publish(self):
        self.progress["calls_this_batch"] = self.calls
        self.progress["updated_utc"] = dt.datetime.now(dt.timezone.utc).isoformat()
        self.progress["calls_last_24h"] = self.state.db.execute(
            "SELECT count(*) FROM calls WHERE timestamp>?", (time.time() - 86400,)).fetchone()[0]
        atomic_json(self.root / "status.json", self.progress)

    def request(self, station, endpoint, first, last=None):
        label = first.isoformat() + ("_" + last.isoformat() if last else "")
        path = self.root / "cache" / station / endpoint / (label + ".json")
        if path.exists():
            return observations(json.loads(path.read_text(encoding="utf-8")), station)
        if self.state.pause_until() > time.time():
            raise Deferred("provider_pause")
        if self.calls >= self.max_calls or not self.state.reserve(time.time()):
            raise Deferred("quota_wait")
        self.calls += 1
        query = dict(stationId=station, format="json", units="e", numericPrecision="decimal",
                     apiKey=self.credentials["apiKey"])
        if last:
            query.update(startDate=first.strftime("%Y%m%d"), endDate=last.strftime("%Y%m%d"))
        else:
            query["date"] = first.strftime("%Y%m%d")
        request = urllib.request.Request("https://api.weather.com/v2/pws/history/" + endpoint + "?"
            + urllib.parse.urlencode(query), headers={"User-Agent": "StationView-CSV-Export/1.0"})
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                body = response.read(20 * 1024 * 1024 + 1)
                if len(body) > 20 * 1024 * 1024:
                    raise ValueError("Response exceeded limit")
                payload = json.loads(body) if body else {"observations": []}
            rows = observations(payload, station)
        except urllib.error.HTTPError as error:
            if error.code in (204, 404):
                payload, rows = {"observations": []}, []
            else:
                self.state.pause_until(time.time() + (86400 if error.code in (401, 403, 429) else 3600))
                self.log("request_failed", station=station, period=label, status=error.code)
                raise Deferred("http_" + str(error.code)) from None
        except (OSError, ValueError, TypeError):
            self.state.pause_until(time.time() + 3600)
            self.log("request_failed", station=station, period=label)
            raise Deferred("request_failed") from None
        atomic_json(path, payload)
        self.log("source_cached", station=station, endpoint=endpoint, period=label, records=len(rows))
        self.publish()
        time.sleep(1)
        return rows

    def run(self, jobs):
        """Inventory every date range first, then retrieve native observation days."""
        # While the daily budget is exhausted, leave the existing CSVs untouched.
        # This avoids repeatedly scanning and rewriting large archives on the SD card.
        status_path = self.root / "status.json"
        used = self.state.db.execute("SELECT count(*) FROM calls WHERE timestamp>?",
                                     (time.time() - 86400,)).fetchone()[0]
        if used >= 1500 and status_path.exists():
            self.progress = json.loads(status_path.read_text(encoding="utf-8"))
            self.progress["status"] = "quota_wait"
            oldest = self.state.db.execute("SELECT min(timestamp) FROM calls WHERE timestamp>?",
                                           (time.time() - 86400,)).fetchone()[0]
            self.progress["next_quota_available_utc"] = dt.datetime.fromtimestamp(
                oldest + 86401, dt.timezone.utc).isoformat()
            self.publish()
            return self.progress
        known = {}
        inventories = {}
        stop = None
        self.progress["phase"] = "inventory"
        # The earliest search starts at the provider's 1995 founding year, without
        # assuming that one empty year rules out data in an older year.
        schedules = []
        for job in jobs:
            station = job["station"]
            first, last = dt.date.fromisoformat(job["start"]), dt.date.fromisoformat(job["end"])
            known[station] = set()
            inventories[station] = False
            schedules.append([(job, a, b) for a, b in blocks(first, last, job.get("reverse", False))])
        try:
            for batch in itertools.zip_longest(*schedules):
                for item in batch:
                    if item is None:
                        continue
                    job, first, last = item
                    station = job["station"]
                    rows = self.request(station, "daily", first, last)
                    for row in rows:
                        day = dt.date.fromisoformat(row["obsTimeLocal"][:10])
                        if first <= day <= last:
                            known[station].add(day.isoformat())
                    self.progress["inventory_station"] = station
                    self.progress["inventory_period"] = [str(first), str(last)]
                    self.progress["available_dates_found"] = {key: len(value) for key, value in known.items()}
                    self.publish()
            for job in jobs:
                station = job["station"]
                inventories[station] = True
                atomic_json(self.root / (station + "-available-dates.json"), sorted(known[station]))
            self.progress["phase"] = "observations"
            self.publish()
            schedules = [[(job["station"], day) for day in sorted(known[job["station"]])] for job in jobs]
            for batch in itertools.zip_longest(*schedules):
                for item in batch:
                    if item:
                        station, day = item
                        self.request(station, "all", dt.date.fromisoformat(day))
        except Deferred as error:
            stop = str(error)
        self.progress["stations"] = [
            {**write_csv(self.root, job["station"], sorted(known[job["station"]]),
                         inventories[job["station"]], self.log),
             "requested_start": job["start"], "requested_end": job["end"],
             "inventory_complete": inventories[job["station"]]}
            for job in jobs]
        complete = all(item["complete"] for item in self.progress["stations"])
        self.progress["status"] = "complete" if complete else stop or "incomplete"
        if complete:
            (self.root / "complete.flag").touch()
        self.publish()
        self.log("batch_finished", status=self.progress["status"], calls=self.calls)
        return self.progress


def main():
    """Run the fixed export job; never open or modify StationView's weather database."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=pathlib.Path, required=True)
    parser.add_argument("--output-dir", type=pathlib.Path, required=True)
    parser.add_argument("--quota-dir", type=pathlib.Path, required=True)
    parser.add_argument("--max-calls", type=int, default=1500)
    args = parser.parse_args()
    if not 0 <= args.max_calls <= 1500:
        parser.error("--max-calls must be between 0 and 1500")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    credentials = json.loads((args.quota_dir / "credentials.json").read_text(encoding="utf-8-sig"))
    jobs = json.loads(args.config.read_text(encoding="utf-8-sig"))
    logs = args.quota_dir.parent / "logs"
    logs.mkdir(exist_ok=True)
    for path in logs.glob("wunderground-export.jsonl*"):
        if path.stat().st_mtime < time.time() - 90 * 86400:
            path.unlink()
    handler = logging.handlers.TimedRotatingFileHandler(logs / "wunderground-export.jsonl",
        when="midnight", backupCount=90, utc=True, encoding="utf-8")
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("wunderground-export")
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    def log(event, **values):
        logger.info({"event": event, **values})
    state = State(args.quota_dir / "state.sqlite", credentials)
    try:
        result = Exporter(args.output_dir, state, credentials, log, args.max_calls).run(jobs)
        print(json.dumps(result))
    finally:
        state.db.close()
        handler.close()


if __name__ == "__main__":
    main()