#!/bin/bash
# Run from the repo root on a disposable-capable Docker engine, after both builds.
set -eu
guest=atlas-gateway-boot-$(cat /proc/sys/kernel/random/uuid)
trap 'docker rm -fv "$guest" >/dev/null' EXIT
docker run -d --name "$guest" --privileged --cgroupns private --tmpfs /run --tmpfs /tmp \
  -v "$PWD/core/dist/image:/core:ro" -v "$PWD/gateway/dist/package:/cli:ro" \
  -e container=docker node:26-slim sh -ec '
  if ! test -x /sbin/init; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends systemd-sysv libpam-systemd dbus-user-session openssl
    mkdir /data /tls
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
      -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 -keyout /tls/machine.key -out /tls/machine.pem
    echo "ATLAS_CONFIG={\"mode\":\"open\",\"port\":8443}" >/etc/test-core.env
    printf "%s\n" "[Service]" "ExecStart=/usr/local/bin/node /core/server.cjs" \
      "EnvironmentFile=/etc/test-core.env" \
      "[Install]" "WantedBy=multi-user.target" >/etc/systemd/system/test-core.service
    systemctl enable test-core.service
    cd /tmp
    npm install --offline -g "./$(npm pack /cli --silent)"
  fi
  exec /sbin/init'
inside() { docker exec "$guest" "$@"; }
tech() { docker exec -u node -w /home/node -e XDG_RUNTIME_DIR=/run/user/1000 "$guest" "$@"; }
wait_for() {
  for i in $(seq 1 180); do
    if "$@" >/dev/null 2>&1; then return; fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$guest")" != true ]; then break; fi
    sleep 1
  done
  docker logs --tail 25 "$guest"
  inside journalctl -n 35 --no-pager
  exit 1
}
wait_for inside test -S /data/admin.sock
inside loginctl enable-linger node
wait_for tech systemctl --user is-active default.target
tech atlas-gateway setup --name North --core https://127.0.0.1:8443 --ca /tls/machine.pem \
  --open --fieldlink ip --trust north.trust
tech atlas-gateway rover-file North --id scout --out scout.rover
tech atlas-gateway boot enable North
unit=$(tech sh -c 'basename .atlas/gateways/North/*.service')
docker restart "$guest"
wait_for tech systemctl --user is-active "$unit"
tech systemctl --user is-enabled "$unit"
wait_for tech sh -c 'atlas-gateway logs North | grep listening'
tech atlas-gateway logs North
tech atlas-gateway stop North
tech atlas-gateway boot disable North
