#!/bin/sh
set -e
cd /app
bun server/index.ts &
BACKEND_PID=$!
trap 'kill $BACKEND_PID' INT TERM
exec caddy run --config /app/Caddyfile.render --adapter caddyfile
