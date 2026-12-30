#!/usr/bin/env bash
# Runs Outlier on a VM where VANTA's Docker stack already owns ports 80 and 443.
# Outlier gets its own container with no public port, and VANTA's Caddy serves
# it over https on a second hostname.
#
#   sudo bash setup-beside-vanta.sh                      outlier.<vm-ip>.sslip.io
#   sudo bash setup-beside-vanta.sh play.example.me      your own DNS name
#
# Run it again after updating Outlier, and after every VANTA rebuild.
# Restarting ends any game in progress.
set -euo pipefail
cd "$(dirname "$0")"
fail() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "Run with sudo."
command -v docker >/dev/null || fail "Docker is not installed."

WEB="$(docker ps -q --filter publish=443 | head -n1)"
[ -n "$WEB" ] || fail "No running container is using port 443. Is VANTA up?"
docker exec "$WEB" caddy version >/dev/null 2>&1 || fail "The container on port 443 is not Caddy."

SAVED=/etc/outlier.domain
DOMAIN="${1:-}"
[ -n "$DOMAIN" ] || DOMAIN="$(cat "$SAVED" 2>/dev/null || true)"
if [ -z "$DOMAIN" ]; then
  IP="$(curl -4 -fsS https://ifconfig.me)" || fail "Could not find the public IP."
  DOMAIN="outlier.${IP//./-}.sslip.io"
fi
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || fail "'$DOMAIN' is not a hostname."

docker build -t outlier .
docker network inspect outlier >/dev/null 2>&1 || docker network create outlier >/dev/null
docker rm -f outlier >/dev/null 2>&1 || true
docker run -d --name outlier --network outlier --restart unless-stopped \
  --memory 256m --cap-drop ALL --security-opt no-new-privileges outlier >/dev/null
docker network connect outlier "$WEB" 2>/dev/null || true

# Add our site to Caddy's config, and check it before touching the live one.
TMP="$(mktemp)"; trap 'rm -f "$TMP" "$TMP.old"' EXIT
docker exec "$WEB" cat /etc/caddy/Caddyfile > "$TMP.old"
sed '/^# outlier begin$/,/^# outlier end$/d' "$TMP.old" > "$TMP"
printf '# outlier begin\n%s {\n\treverse_proxy outlier:3000\n}\n# outlier end\n' "$DOMAIN" >> "$TMP"
chmod 644 "$TMP" "$TMP.old"
docker cp "$TMP" "$WEB:/tmp/Caddyfile.new"
docker exec "$WEB" caddy validate --adapter caddyfile --config /tmp/Caddyfile.new >/dev/null 2>&1 \
  || fail "The new Caddy config is invalid. VANTA was not changed."
docker cp "$TMP" "$WEB:/etc/caddy/Caddyfile"
if ! docker exec "$WEB" caddy reload --adapter caddyfile --config /etc/caddy/Caddyfile; then
  docker cp "$TMP.old" "$WEB:/etc/caddy/Caddyfile"
  fail "Caddy refused the reload. The old config is back."
fi
echo "$DOMAIN" > "$SAVED"
echo "Outlier: https://$DOMAIN  (the certificate can take a minute)"
