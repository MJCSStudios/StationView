#!/usr/bin/env python3
"""Interactive setup: secrets stay in the terminal and a root-only Pi file."""
import getpass
import os
from pathlib import Path
import re
import shlex
import socket
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlparse

def run(*args):
    subprocess.run(args, check=True)

# Read the same root-owned configuration as backup.sh; never evaluate shell code.
deployment = Path("/etc/stationview/deployment.env")
if deployment.exists():
    for line in deployment.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        name, value = line.split("=", 1)
        values = shlex.split(value)
        if not re.fullmatch(r"STATIONVIEW_[A-Z_]+", name) or len(values) != 1:
            raise SystemExit("Invalid deployment configuration.")
        os.environ.setdefault(name, values[0])

print("StationView Backblaze B2 setup")
print("Use a dedicated private bucket and a bucket-restricted key with list/read/write/delete permissions.")
print("Keep the Restic password in your password manager; losing it makes recovery impossible.")
endpoint = input("B2 S3 endpoint (https://s3.REGION.backblazeb2.com): ").strip().rstrip("/")
if not endpoint.startswith("https://"):
    endpoint = "https://" + endpoint
parsed = urlparse(endpoint)
if not re.fullmatch(r"s3[.]([a-z0-9-]+)[.]backblazeb2[.]com", parsed.hostname or "") or parsed.path or parsed.query or parsed.username:
    raise SystemExit("Invalid B2 S3 endpoint.")
region = parsed.hostname.split(".")[1]
bucket = input("Bucket name: ").strip()
if not re.fullmatch(r"[A-Za-z0-9-]{6,63}", bucket):
    raise SystemExit("Invalid bucket name.")
prefix = input("Repository prefix [stationview]: ").strip() or "stationview"
if not re.fullmatch(r"[A-Za-z0-9_/-]+", prefix) or ".." in prefix:
    raise SystemExit("Invalid repository prefix.")
key = getpass.getpass("Application key ID (hidden): ").strip()
secret = getpass.getpass("Application key (hidden): ").strip()
password = getpass.getpass("Restic encryption password (hidden): ")
if not key or not secret or not password:
    raise SystemExit("Credentials and password must not be empty.")
if password != getpass.getpass("Confirm Restic password: "):
    raise SystemExit("Passwords do not match.")
mode = input("Create NEW repository at this prefix? [yes/no]: ").strip().lower()
if mode not in ("yes", "no"):
    raise SystemExit("Answer yes for a new repository, no for an existing repository.")
env = {
    "RESTIC_REPOSITORY": "s3:" + endpoint + "/" + bucket + "/" + prefix.strip("/"),
    "AWS_ACCESS_KEY_ID": key,
    "AWS_SECRET_ACCESS_KEY": secret,
    "AWS_DEFAULT_REGION": region,
    "RESTIC_PASSWORD": password,
    "RESTIC_CACHE_DIR": "/var/cache/stationview-restic",
}
os.environ.update(env)
# Do not overwrite a previously configured repository's credentials.
folder = Path("/etc/stationview/backup")
folder.mkdir(mode=0o700, parents=True, exist_ok=True)
path = folder / "credentials"
if path.exists():
    raise SystemExit("Backup credentials already exist; leaving the existing configuration unchanged.")
if mode == "yes":
    run("restic", "init")
else:
    run("restic", "snapshots")
fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as handle:
    for name, value in env.items():
        handle.write(name + "=" + shlex.quote(value) + "\n")
run("systemctl", "start", "stationview-backup.service")
# A real download and SQLite integrity check establish that recovery works.
with tempfile.TemporaryDirectory(prefix="stationview-restore-") as target:
    run("restic", "restore", "latest", "--tag", "stationview", "--host", os.environ.get("STATIONVIEW_BACKUP_HOST", socket.gethostname()), "--target", target, "--include", "/var/lib/stationview-backup/weather.sqlite")
    database = Path(target) / "var/lib/stationview-backup/weather.sqlite"
    connection = sqlite3.connect("file:" + str(database) + "?mode=ro", uri=True)
    if connection.execute("pragma integrity_check").fetchone()[0] != "ok":
        raise SystemExit("Restored database failed integrity check. Timers remain disabled.")
    print("Restored database verified; readings:", connection.execute("select count(*) from readings").fetchone()[0])
    connection.close()
run("systemctl", "enable", "--now", "stationview-backup.timer", "stationview-backup-maintenance.timer")
print("SUCCESS: Hourly backups enabled; restore test passed.")
