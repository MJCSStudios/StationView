"""Release installation tests: preservation, archive safety, and rollback."""
from contextlib import closing
import importlib.util
import io
import json
import pathlib
import os
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch, MagicMock

path = pathlib.Path(__file__).resolve().parents[2] / "deploy/raspberry-pi/Deploy-Release.py"
spec = importlib.util.spec_from_file_location("deployment", path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name).resolve()
        self.previous = self.root / "releases/previous"
        self.previous.mkdir(parents=True)
        (self.root / "staging").mkdir()
        (self.root / "data").mkdir()
        self.launcher = '#!/bin/sh\ncd "$(dirname "$0")"\nexport Weather__Database="/persistent/weather.sqlite"\ncd "releases/previous"\nexec dotnet MJCS.StationView.Web.dll --urls http://0.0.0.0:9000\n'
        (self.root / "start.sh").write_text(self.launcher)
        (self.root / "start.sh").chmod(0o755)
        with closing(sqlite3.connect(self.root / "data/weather.sqlite")) as db, db:
            db.execute("CREATE TABLE readings(value REAL)")
            db.execute("INSERT INTO readings VALUES(61.2345)")
        self.release = "stationview-20261120T000000Z-abcd1234"
        self.package = self.root / "staging" / (self.release + ".tar.gz")
        self.commands = []

    def tearDown(self):
        self.temp.cleanup()

    def package_files(self, extra=None):
        files = {"MJCS.StationView.Web.dll": b"test", "MJCS.StationView.Web.runtimeconfig.json": b"{}",
                 "MJCS.StationView.Web.deps.json": b"{}", "wwwroot/index.html": b"test",
                 "wwwroot/deployment.json": json.dumps({"releaseId": self.release}).encode()}
        with tarfile.open(self.package, "w:gz") as archive:
            for name, data in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
            if extra:
                archive.addfile(extra, io.BytesIO(b"bad") if extra.isfile() else None)

    def manage(self, *args):
        self.commands.append(args)

    def activate(self, health):
        return m.activate(self.root, self.release, self.package, self.previous,
                          "stationview-test", self.manage, health)

    def test_launcher_preserves_settings_and_ports(self):
        changed = m.rewrite_launcher(self.launcher, "releases/previous", "releases/new")
        self.assertEqual(changed.replace("releases/new", "releases/previous"), self.launcher)
        with self.assertRaises(ValueError):
            m.rewrite_launcher(self.launcher, "releases/wrong", "releases/new")

    def test_success_retains_old_release_and_online_database_backup(self):
        self.package_files()
        result = self.activate(lambda *args: None)
        self.assertEqual(result["status"], "deployed")
        self.assertTrue(self.previous.exists())
        self.assertIn(self.release, (self.root / "start.sh").read_text())
        if os.name != "nt":
            self.assertTrue((self.root / "start.sh").stat().st_mode & 0o100)
        with closing(sqlite3.connect(pathlib.Path(result["rollback"]) / "weather.sqlite")) as db, db:
            self.assertEqual(db.execute("SELECT value FROM readings").fetchone()[0], 61.2345)
        self.assertEqual(self.commands[-1], ("systemctl", "is-active", "--quiet", "stationview-test"))

    def test_failed_health_restores_launcher_and_restarts_previous_release(self):
        self.package_files()
        def fail(*args):
            raise RuntimeError("Simulated startup failure")
        with self.assertRaisesRegex(RuntimeError, "restored"):
            self.activate(fail)
        self.assertEqual((self.root / "start.sh").read_text(), self.launcher)
        self.assertEqual(self.commands[-1], ("sudo", "-n", "systemctl", "restart", "stationview-test"))
        with closing(sqlite3.connect(self.root / "data/weather.sqlite")) as db, db:
            self.assertEqual(db.execute("SELECT count(*) FROM readings").fetchone()[0], 1)

    def test_path_traversal_is_rejected_before_service_changes(self):
        info = tarfile.TarInfo("../escape.txt")
        info.size = 3
        self.package_files(info)
        with self.assertRaisesRegex(ValueError, "invalid path"):
            self.activate(lambda *args: None)
        self.assertEqual(self.commands, [])
        self.assertFalse((self.root / "releases/escape.txt").exists())

    def test_links_are_rejected_before_service_changes(self):
        info = tarfile.TarInfo("unsafe-link")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        self.package_files(info)
        with self.assertRaisesRegex(ValueError, "unsupported link"):
            self.activate(lambda *args: None)
        self.assertEqual(self.commands, [])

    def test_unexpected_active_directory_is_rejected(self):
        self.package_files()
        other = self.root / "unrelated"
        other.mkdir()
        with self.assertRaisesRegex(ValueError, "outside"):
            m.activate(self.root, self.release, self.package, other,
                       "stationview-test", self.manage, lambda *args: None)
        self.assertEqual(self.commands, [])

    def test_secure_health_verifies_localhost_with_the_private_ca(self):
        response = MagicMock()
        response.__enter__.return_value = response
        with patch.object(m.ssl, "create_default_context") as context, \
             patch.object(m.urllib.request, "urlopen", return_value=response) as request, \
             patch.object(m.json, "load", side_effect=[{"stationModel": "test"},
                 {"releaseId": self.release}, {"stationModel": "test"}, {"releaseId": self.release}]):
            m.check_health(self.root, self.release, True)
        urls = [call[0][0] for call in request.call_args_list]
        self.assertEqual(urls[2], "https://localhost:9043/api/weather/current")
        self.assertEqual(request.call_args_list[2][1]["context"], context.return_value)
        context.assert_called_once_with(cafile=str(self.root / "stationview-local-ca.crt"))


if __name__ == "__main__":
    unittest.main()
