#!/bin/sh
# Add HTTPS on 9043, preserving station ingestion on HTTP port 9000.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
if [ -f /etc/stationview/deployment.env ]; then
    . /etc/stationview/deployment.env
fi
root=${STATIONVIEW_ROOT:-/srv/stationview}
app_user=${STATIONVIEW_USER:-stationview}
app_group=${STATIONVIEW_GROUP:-$app_user}
[ -f "$root/start.sh" ] || { echo "StationView launcher not found." >&2; exit 1; }
[ -f ./Renew-Certificate.sh ] || { echo "Run from the scripts directory." >&2; exit 1; }
umask 077
install -d -o root -g root -m 700 /etc/stationview/pki
install -d -o root -g "$app_group" -m 750 /etc/stationview/tls
pki=/etc/stationview/pki
if [ ! -e "$pki/ca.crt" ] && [ ! -e "$pki/ca.key" ]; then
    openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 \
        -subj "/CN=StationView Local CA" -keyout "$pki/ca.key" -out "$pki/ca.crt" \
        -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
        -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
fi
[ -f "$pki/ca.crt" ] && [ -f "$pki/ca.key" ] || { echo "Incomplete CA; refusing to replace it." >&2; exit 1; }
install -o root -g root -m 755 ./Renew-Certificate.sh /usr/local/sbin/stationview-renew-certificate
/usr/local/sbin/stationview-renew-certificate
# Only export the public CA certificate to the application user's directory.
install -o "$app_user" -g "$app_group" -m 644 "$pki/ca.crt" "$root/stationview-local-ca.crt"
install -d -m 755 /etc/systemd/system/stationview.service.d
dropin=/etc/systemd/system/stationview.service.d/https.conf
previous=$(mktemp)
trap 'rm -f "$previous"' EXIT
had_previous=false
if [ -e "$dropin" ]; then cp -p "$dropin" "$previous"; had_previous=true; fi
cat > "$dropin" <<'EOF'
[Service]
Environment=Kestrel__Endpoints__Http__Url=http://0.0.0.0:9000
Environment=Kestrel__Endpoints__Https__Url=https://0.0.0.0:9043
Environment=Kestrel__Endpoints__Https__Certificate__Path=/etc/stationview/tls/stationview.crt
Environment=Kestrel__Endpoints__Https__Certificate__KeyPath=/etc/stationview/tls/stationview.key
EOF
chmod 644 "$dropin"
systemctl daemon-reload
systemctl restart stationview
ready=false
for attempt in $(seq 1 30); do
    if curl -fsS --cacert "$pki/ca.crt" https://localhost:9043/api/weather/current >/dev/null 2>&1; then ready=true; break; fi
    sleep 1
done
if [ "$ready" != true ]; then
    echo "HTTPS failed; restoring the previous endpoint configuration." >&2
    if [ "$had_previous" = true ]; then cp "$previous" "$dropin"; else rm -f "$dropin"; fi
    systemctl daemon-reload
    systemctl restart stationview
    exit 1
fi
cat > /etc/systemd/system/stationview-certificate.service <<'EOF'
[Unit]
Description=Renew StationView local HTTPS certificate
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/stationview-renew-certificate
UMask=0077
EOF
cat > /etc/systemd/system/stationview-certificate.timer <<'EOF'
[Unit]
Description=Check StationView certificate expiry daily
[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true
[Install]
WantedBy=timers.target
EOF
chmod 644 /etc/systemd/system/stationview-certificate.service /etc/systemd/system/stationview-certificate.timer
systemctl daemon-reload
systemctl enable --now stationview-certificate.timer
curl -fsS http://localhost:9000/api/weather/current >/dev/null
openssl x509 -in "$pki/ca.crt" -noout -fingerprint -sha256
echo "HTTPS enabled at https://localhost:9043/; HTTP uploads remain on port 9000."
