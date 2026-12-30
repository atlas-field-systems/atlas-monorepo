#!/usr/bin/env bash
# Build the page and start everything behind one private Tailscale address. Stop it with down.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
host=$(tailscale status --json | node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).Self.DNSName.replace(/\.$/, "")')
export ATLAS_ORIGIN="https://$host:8444" ATLAS_PORT=4180 ATLAS_FRONT=4181

test -d ../node_modules && test -d ../protocol/node_modules || { npm --prefix .. ci; npm --prefix ../protocol ci; }
npm --prefix .. run build
npm --prefix ../gateway run build
test -d node_modules || npm ci
npm run build
systemctl --user stop atlas-interface 2>/dev/null || true
systemd-run --user -d -E PATH -E ATLAS_ORIGIN -E ATLAS_PORT -E ATLAS_FRONT --unit atlas-interface --collect node dev/stack.js
tailscale serve --bg --https=8444 "http://127.0.0.1:$ATLAS_FRONT" >/dev/null
echo "$ATLAS_ORIGIN"
