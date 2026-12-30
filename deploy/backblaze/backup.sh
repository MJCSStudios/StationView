#!/bin/bash
set -euo pipefail
umask 077
exec 9>/run/lock/stationview-backup.lock
flock -n 9 || exit 0
set -a
source /etc/stationview/backup/credentials
set +a
if [ -f /etc/stationview/deployment.env ]; then
    . /etc/stationview/deployment.env
fi
export STATIONVIEW_ROOT=${STATIONVIEW_ROOT:-/srv/stationview}
backup_host=${STATIONVIEW_BACKUP_HOST:-$(hostname)}
export RESTIC_CACHE_DIR=/var/cache/stationview-restic
mkdir -p /var/lib/stationview-backup "$RESTIC_CACHE_DIR"
trap 'rm -f /var/lib/stationview-backup/weather.sqlite.tmp' EXIT
# SQLite's online backup API includes committed WAL transactions without stopping uploads.
python3 - <<'PY'
import sqlite3, os
from pathlib import Path
source = sqlite3.connect((Path(os.environ["STATIONVIEW_ROOT"]) / "data/weather.sqlite").as_uri() + "?mode=ro", uri=True, timeout=60)
target = sqlite3.connect("/var/lib/stationview-backup/weather.sqlite.tmp")
source.backup(target, pages=256, sleep=0.1)
assert target.execute("pragma quick_check").fetchone()[0] == "ok", "Snapshot integrity failure"
target.close()
source.close()
os.replace("/var/lib/stationview-backup/weather.sqlite.tmp", "/var/lib/stationview-backup/weather.sqlite")
PY
# Save deployment configuration, but exclude the backup credential/password file.
restic backup --tag stationview --host "$backup_host" /var/lib/stationview-backup/weather.sqlite "$STATIONVIEW_ROOT/start.sh" /etc/systemd/system/stationview.service /etc/systemd/system/stationview.service.d /etc/stationview/tls --json
if [[ "${1:-}" == maintenance ]]; then
    restic forget --tag stationview --host "$backup_host" --group-by host,tags --keep-hourly 48 --keep-daily 7 --keep-weekly 5 --keep-monthly 12 --prune
    restic check --read-data-subset=5%
fi
date -u +%FT%TZ > /var/lib/stationview-backup/last-success
