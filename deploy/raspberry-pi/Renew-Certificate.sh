#!/bin/sh
# Root-only signing authority; renew when fewer than 30 days remain.
set -eu
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
if [ -f /etc/stationview/deployment.env ]; then
    . /etc/stationview/deployment.env
fi
app_group=${STATIONVIEW_GROUP:-stationview}
common_name=$(hostname -s)
dns_names=${STATIONVIEW_TLS_DNS_NAMES:-$common_name}
pki=/etc/stationview/pki
tls=/etc/stationview/tls
force=false
if [ "$#" -gt 0 ] && [ "$1" = "--force" ]; then force=true; fi
if [ "$force" != true ] && [ -f "$tls/stationview.crt" ] &&
    openssl x509 -checkend 2592000 -noout -in "$tls/stationview.crt" >/dev/null; then
    echo "StationView certificate does not need renewal."
    exit 0
fi
umask 077
stage=$(mktemp -d /etc/stationview/certificate.XXXXXX)
trap 'rm -f "$stage/request.csr" "$stage/server.key" "$stage/server.crt" "$stage/extensions.cnf"; rmdir "$stage"' EXIT
san="DNS:localhost,IP:127.0.0.1"
for name in $(printf '%s' "$dns_names" | tr ',' ' '); do
    case "$name" in ''|*[!A-Za-z0-9.-]*) echo "Invalid certificate DNS name." >&2; exit 1;; esac
    san="$san,DNS:$name"
done
san="$san,DNS:$common_name"
for address in $(hostname -I); do san="$san,IP:$address"; done
cat > "$stage/extensions.cnf" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$san
EOF
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=$common_name" \
    -keyout "$stage/server.key" -out "$stage/request.csr" 2>/dev/null
openssl x509 -req -in "$stage/request.csr" -CA "$pki/ca.crt" -CAkey "$pki/ca.key" \
    -CAcreateserial -out "$stage/server.crt" -days 365 -sha256 -extfile "$stage/extensions.cnf"
openssl verify -CAfile "$pki/ca.crt" -verify_hostname "$common_name" "$stage/server.crt"
# The application group can read the server key, but never the CA signing key.
install -o root -g "$app_group" -m 640 "$stage/server.key" "$tls/server.next.key"
install -o root -g "$app_group" -m 644 "$stage/server.crt" "$tls/server.next.crt"
mv "$tls/server.next.key" "$tls/stationview.key"
mv "$tls/server.next.crt" "$tls/stationview.crt"
if [ -f /etc/systemd/system/stationview.service.d/https.conf ]; then systemctl restart stationview; fi
echo "StationView TLS certificate issued."
