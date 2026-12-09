#!/bin/sh
set -eu

OPENFRONT_PROXY_KEY=$(cat /run/secrets/openfront-sso/proxy-key)
[ "${#OPENFRONT_PROXY_KEY}" -eq 64 ]
case "$OPENFRONT_PROXY_KEY" in
    *[!0-9a-f]*) exit 1 ;;
esac
export OPENFRONT_PROXY_KEY
exec caddy run --config /etc/openfront/Caddyfile --adapter caddyfile
