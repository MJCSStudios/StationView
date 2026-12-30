"""Isolated tests for full-detail CSV exports and shared quota protection."""
import csv
import datetime as dt
import json
import pathlib
import sys
import tempfile
import unittest
import urllib.error
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "src/tools"))
import wunderground_export as m
from wunderground_backfill import State


class ExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.credentials = dict(apiKey="test-secret", initialUsedCalls=0,
            initialUsageUtc=dt.datetime.now(dt.timezone.utc).isoformat())
        self.state = State(self.root / "quota.sqlite", self.credentials)
        self.events = []
        self.station = "TESTSTATION02"
        self.day = "2018-04-01"
        self.job = dict(station=self.station, start=self.day, end=self.day)
        self.row = dict(stationID=self.station, obsTimeLocal=self.day + " 12:00:00",
            obsTimeUtc="2018-04-01T19:00:00Z", epoch=1522609200, humidityAvg=0,
            imperial=dict(tempAvg=61.23456789, precipRate=None))

    def tearDown(self):
        self.state.db.close()
        self.temp.cleanup()

    def log(self, event, **values):
        self.events.append(dict(event=event, **values))

    def cache(self, endpoint, period, rows):
        m.atomic_json(self.root / "cache" / self.station / endpoint / (period + ".json"),
                      {"observations": rows})

    def test_blocks_cover_inclusive_range_and_reverse(self):
        first, last = dt.date(2018, 4, 1), dt.date(2018, 6, 2)
        result = m.blocks(first, last)
        self.assertEqual(result[0][0], first)
        self.assertEqual(result[-1][-1], last)
        self.assertTrue(all((b-a).days <= 30 for a,b in result))
        for left, right in zip(result, result[1:]):
            self.assertEqual(left[1] + dt.timedelta(days=1), right[0])
        self.assertEqual(m.blocks(first, last, True), list(reversed(result)))

    def test_flatten_preserves_all_fields_null_zero_and_precision(self):
        self.assertEqual(m.flatten(self.row)["imperial.tempAvg"], 61.23456789)
        self.assertIsNone(m.flatten(self.row)["imperial.precipRate"])
        self.assertEqual(m.flatten(self.row)["humidityAvg"], 0)
        self.assertEqual(m.flatten({"extra": [1, 2]})["extra"], "[1, 2]")

    def test_csv_preserves_columns_dates_precision_and_empty_cells(self):
        second = {**self.row, "extraSensor": 9.123456789}
        self.cache("all", self.day, [self.row, second])
        result = m.write_csv(self.root, self.station, [self.day], True, self.log)
        with (self.root / result["file"]).open(encoding="utf-8-sig", newline="") as file:
            rows = list(csv.DictReader(file))
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["imperial.tempAvg"], "61.23456789")
        self.assertEqual(rows[0]["imperial.precipRate"], "")
        self.assertEqual(rows[0]["humidityAvg"], "0")
        self.assertEqual(rows[0]["extraSensor"], "")
        self.assertEqual(rows[1]["extraSensor"], "9.123456789")
        self.assertEqual(rows[0]["units"], "imperial")
        self.assertEqual(rows[0]["sourceDate"], self.day)

    def test_missing_days_are_partial_and_not_fabricated(self):
        self.cache("all", self.day, [])
        result = m.write_csv(self.root, self.station, [self.day, "2018-04-02"], True, self.log)
        self.assertFalse(result["complete"])
        self.assertEqual(result["rows"], 0)
        self.assertTrue(result["file"].endswith(".partial.csv"))
        self.assertEqual(result["empty_full_detail_dates"], [self.day])

    def test_wrong_station_and_error_payload_are_rejected(self):
        for payload in ({}, {"observations": [None]}, {"observations": [{"stationID": "OTHER"}]}):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                m.observations(payload, self.station)

    def test_cached_job_completes_without_using_quota(self):
        self.cache("daily", self.day + "_" + self.day, [self.row])
        self.cache("all", self.day, [self.row])
        exporter = m.Exporter(self.root, self.state, self.credentials, self.log, 0)
        result = exporter.run([self.job])
        self.assertEqual(result["status"], "complete")
        self.assertEqual(exporter.calls, 0)
        self.assertTrue((self.root / "complete.flag").exists())
        self.assertEqual(result["stations"][0]["rows"], 1)

    def test_quota_wait_creates_partial_csv_and_resumes_cached_inventory(self):
        self.cache("daily", self.day + "_" + self.day, [self.row])
        exporter = m.Exporter(self.root, self.state, self.credentials, self.log, 0)
        result = exporter.run([self.job])
        self.assertEqual(result["status"], "quota_wait")
        self.assertFalse((self.root / "complete.flag").exists())
        self.cache("all", self.day, [self.row])
        result = exporter.run([self.job])
        self.assertEqual(result["status"], "complete")
        self.assertFalse((self.root / (self.station + "-observations.partial.csv")).exists())

    def test_http_errors_count_and_never_log_authenticated_url(self):
        exporter = m.Exporter(self.root, self.state, self.credentials, self.log)
        error = urllib.error.HTTPError("secret-url", 429, "secret-key", {}, None)
        with patch.object(m.urllib.request, "urlopen", side_effect=error):
            with self.assertRaises(m.Deferred):
                exporter.request(self.station, "all", dt.date.fromisoformat(self.day))
        self.assertEqual(exporter.calls, 1)
        self.assertNotIn("secret", json.dumps(self.events))
        self.assertGreater(self.state.pause_until(), 0)


if __name__ == "__main__":
    unittest.main()
