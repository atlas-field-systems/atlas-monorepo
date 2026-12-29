#!/bin/bash
# Run after the Core and Gateway builds on Linux.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
pack=$(npm pack ./dist/package --silent --pack-destination "$root")
npm install --offline -g --prefix "$root" "$root/$pack"
cp dist/atlas-rover.mjs "$root"
export ATLAS_HOME="$root" TMPDIR="$root"
# A private PID namespace releases both network holders even on test failure.
unshare --map-root-user --net --pid --fork --kill-child --mount-proc bash -eu <<'NET'
ip link set lo up
network() {
  unshare --net sh -ec 'ip link set lo up; echo $$; exec sleep infinity'
}
read -r router < <(network)
read -r field < <(network)
router() { nsenter -n -t "$router" "$@"; }
field() { nsenter -n -t "$field" "$@"; }
ip link add core0 type veth peer name west netns "$router"
ip link add field0 netns "$field" type veth peer name east netns "$router"
ip addr add 10.1.0.2/24 dev core0
ip link set core0 up
ip route add default via 10.1.0.1
field ip addr add 10.2.0.2/24 dev field0
field ip link set field0 up
field ip route add default via 10.2.0.1
router ip addr add 10.1.0.1/24 dev west
router ip addr add 10.2.0.1/24 dev east
router ip link set west up
router ip link set east up
router sysctl -qw net.ipv4.ip_forward=1
field ip route get 10.1.0.2 >/dev/null
export router field
exec node --test --test-timeout=60000 test/routed.js
NET
