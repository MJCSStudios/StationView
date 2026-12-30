"""Behavioral tests for restartable, non-destructive outdoor history recovery."""
import datetime as dt
import importlib.util
import json
import pathlib
import sqlite3
import tempfile
import unittest
import urllib.error
from zoneinfo import ZoneInfo

MODULE = pathlib.Path(__file__).resolve().parents[2] / "src/tools/wunderground_backfill.py"
spec = importlib.util.spec_from_file_location("backfill", MODULE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class BackfillTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.db = sqlite3.connect(self.root / "weather.sqlite")
        self.db.executescript("""CREATE TABLE readings(
            id INTEGER PRIMARY KEY, observed INTEGER UNIQUE, received INTEGER NOT NULL,
            sample_time INTEGER GENERATED ALWAYS AS(coalesce(observed,received)) STORED,
            metrics TEXT NOT NULL);
            CREATE INDEX readings_sample_time ON readings(sample_time);""")
        self.zone = ZoneInfo("America/Los_Angeles")
        self.day = dt.date(2025, 5, 12)
        self.stamp = m.midnight(self.day, self.zone) + 3600
        self.credentials = dict(apiKey="test-secret", stationId="TESTSTATION03",
            initialUsedCalls=1, initialUsageUtc=dt.datetime.now(m.UTC).isoformat())
        self.state = m.State(self.root / "state.sqlite", self.credentials)
        self.cache = self.root / "cache"
        self.cache.mkdir()
        self.events = []

    def tearDown(self):
        self.db.close()
        self.state.db.close()
        self.temp.cleanup()

    def payload(self, stamp=None):
        return {"observations": [dict(stationID="TESTSTATION03",
            epoch=self.stamp if stamp is None else stamp, humidityAvg=70,
            imperial=dict(tempAvg=61.23456789, dewptAvg=51.2,
                precipTotal=0.123456, windspeedAvg=2.3))]}

    def log(self, event, **fields):
        self.events.append((event, fields))

    def run_batch(self, **kwargs):
        return m.recover(self.db, self.state, self.cache, self.credentials,
            self.day, self.day, self.zone, self.log, wait=lambda _: None, **kwargs)

    def test_mapping_preserves_precision_and_excludes_indoor(self):
        payload = self.payload()
        payload["observations"][0]["imperial"]["tempinf"] = 72
        metrics = m.map_readings(payload, "TESTSTATION03", self.day, self.zone)[0][1]
        self.assertEqual(metrics["tempf"], 61.23456789)
        self.assertEqual(metrics["dailyrainin"], 0.123456)
        self.assertNotIn("tempinf", metrics)

    def test_invalid_payloads_and_station_are_rejected(self):
        for payload in (None, [], {}, {"observations": [None]},
                        {"observations": [{"stationID": "OTHER"}]}):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                m.map_readings(payload, "TESTSTATION03", self.day, self.zone)

    def test_invalid_values_and_out_of_day_are_not_imported(self):
        payload = self.payload()
        payload["observations"] += [dict(stationID="TESTSTATION03", epoch=True),
            dict(stationID="TESTSTATION03", epoch=float("nan"))]
        payload["observations"][0]["imperial"] = None
        self.assertEqual(m.map_readings(payload, "TESTSTATION03", self.day, self.zone), [])
        self.assertEqual(m.map_readings(self.payload(self.stamp - 86400),
            "TESTSTATION03", self.day, self.zone), [])

    def test_existing_outdoor_and_indoor_values_are_preserved(self):
        original = {"tempf": 65.5, "tempinf": 72.1, "temp1f": 73.2}
        self.db.execute("INSERT INTO readings(observed,received,metrics) VALUES(?,?,?)",
            (self.stamp, self.stamp + 10, json.dumps(original)))
        self.db.commit()
        rows = m.map_readings(self.payload(), "TESTSTATION03", self.day, self.zone)
        self.assertEqual(m.import_readings(self.db, rows, self.day, self.zone, self.stamp + 20), (0, 1, 0))
        result = self.db.execute("SELECT received,metrics FROM readings").fetchone()
        self.assertEqual(result[0], self.stamp + 10)
        saved = json.loads(result[1])
        for key, value in original.items():
            self.assertEqual(saved[key], value)
        self.assertEqual(saved["humidity"], 70)

    def test_nearby_existing_report_skipped_but_new_cadence_preserved(self):
        self.db.execute("INSERT INTO readings(observed,received,metrics) VALUES(?,?,?)",
            (self.stamp, self.stamp, '{"tempf":65}'))
        self.db.commit()
        readings = [(self.stamp + 100, {"tempf": 60}),
                    (self.stamp + 600, {"tempf": 61}),
                    (self.stamp + 660, {"tempf": 62})]
        self.assertEqual(m.import_readings(self.db, readings, self.day, self.zone, self.stamp), (2, 0, 1))

    def test_quota_is_1500_and_survives_restart(self):
        now = dt.datetime.now(m.UTC).timestamp()
        for _ in range(1499):
            self.assertTrue(self.state.reserve(now))
        self.assertFalse(self.state.reserve(now))
        self.state.db.close()
        self.state = m.State(self.root / "state.sqlite", self.credentials)
        self.assertFalse(self.state.reserve(now))
        self.assertTrue(self.state.reserve(now + 86401))

    def test_recovery_caches_backs_up_and_checkpoints(self):
        result = self.run_batch(fetch=lambda *args: self.payload())
        self.assertEqual(result["inserted"], 1)
        self.assertEqual(result["calls"], 1)
        self.assertEqual(len(list(self.root.glob("before-import-*.sqlite"))), 1)
        again = self.run_batch(fetch=lambda *args: self.fail("Must not refetch"))
        self.assertEqual(again["calls"], 0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM readings").fetchone()[0], 1)

    def test_cached_response_uses_no_quota(self):
        (self.cache / "TESTSTATION03-2025-05-12.json").write_text(json.dumps(self.payload()))
        result = self.run_batch(max_calls=0, fetch=lambda *args: self.fail("Must use cache"))
        self.assertEqual(result["calls"], 0)
        self.assertEqual(result["inserted"], 1)

    def test_quota_limit_does_not_request(self):
        result = self.run_batch(max_calls=0, fetch=lambda *args: self.fail("No budget"))
        self.assertEqual(result["status"], "quota_wait")

    def test_empty_day_is_checkpointed_without_inventing_values(self):
        result = self.run_batch(fetch=lambda *args: {"observations": []})
        self.assertEqual(result["unavailable_days"], 1)
        self.assertEqual(result["inserted"], 0)
        self.assertTrue(self.state.completed("TESTSTATION03", self.day.isoformat()))

    def test_http_failure_counts_attempt_and_pauses_without_logging_key(self):
        def fetch(*args):
            raise urllib.error.HTTPError("secret-url", 429, "secret", {}, None)
        result = self.run_batch(fetch=fetch)
        self.assertEqual(result["status"], "http_429")
        self.assertEqual(result["calls"], 1)
        self.assertNotIn("secret", json.dumps(self.events))
        self.assertEqual(self.run_batch(fetch=fetch)["status"], "paused")

    def test_invalid_response_pauses_without_checkpoint(self):
        result = self.run_batch(fetch=lambda *args: {"error": "bad"})
        self.assertEqual(result["status"], "invalid_response")
        self.assertFalse(self.state.completed("TESTSTATION03", self.day.isoformat()))

    def test_dst_midnights_and_empty_plan(self):
        day = dt.date(2025, 3, 9)
        self.assertEqual(m.midnight(day + dt.timedelta(days=1), self.zone)
            - m.midnight(day, self.zone), 23 * 3600)
        self.assertEqual(m.plan_days(self.db, self.day, self.day, self.zone)[0]["empty"], True)


if __name__ == "__main__":
    unittest.main()
