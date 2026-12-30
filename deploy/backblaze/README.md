# Backblaze backups

Run Configure-Backblaze.ps1 to enter credentials in an interactive SSH terminal. Secrets are not saved on Windows or included in source control. On the Pi they are stored root-only in `/etc/stationview/backup/credentials`. Save the Restic password separately in a password manager.

Use a dedicated private bucket, its S3 HTTPS endpoint, and a bucket-restricted application key with list/read/write/delete access. Use a separate prefix such as stationview. Existing repositories require their original password. Do not configure bucket lifecycle deletion against Restic repository objects.

Hourly backups use Python's SQLite online backup API, validate the snapshot, then upload it encrypted via Restic. They include the database (which contains sensor names and settings), start.sh, application systemd configuration, and TLS files. They exclude logs, old releases, backup credentials, and separate Wunderground export archives. Keep the application source/builds elsewhere for rebuilding the app.

Retention: 48 hourly, 7 daily, 5 weekly, 12 monthly snapshots. Weekly maintenance prunes unreferenced objects and checks 5% of repository data. Timers catch up after downtime. The first backup is restored and SQLite integrity checked before timers are enabled.

Status:
```
    sudo systemctl list-timers 'stationview-backup*'
    sudo journalctl -u stationview-backup.service -n 60
    sudo cat /var/lib/stationview-backup/last-success
```

Manual backup:
    `sudo systemctl start stationview-backup.service`

Restore to a separate folder (never overwrite the live database):
```
    sudo bash
    set -a
    source /etc/stationview/deployment.env
    source /etc/stationview/backup/credentials
    set +a
    restic snapshots --tag stationview
    restic restore latest --tag stationview --host "$STATIONVIEW_BACKUP_HOST" --target /root/stationview-restore
```

The restored database is `/root/stationview-restore/var/lib/stationview-backup/weather.sqlite`. Validate it before stopping the app and arranging a controlled replacement. Restic and the bucket credentials plus encryption password are required on a replacement machine. The backup does not contain its own credentials.

Systemd journals record job outcomes; no external failure notifications are configured. Check the last-success timestamp periodically.

The SSH target/key come from user secrets. Before installing server scripts, render private maintenance configuration using `../Export-LocalConfiguration.ps1` and install `deployment.env` as described in `../DEPLOYMENT.md`. Preserve the existing `backup-host` value so retention and restore continue to select the original backup history.