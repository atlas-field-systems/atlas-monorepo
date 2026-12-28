#!/bin/bash
# Run only on a Linux test engine. Guest owns its init, cgroups, storage and Docker daemon.
set -eu
id=$(cat /proc/sys/kernel/random/uuid)
guest=atlas-boot-$id
image=ghcr.io/atlas-field-systems/atlas-core:$id
trap 'docker rm -fv "$guest" >/dev/null; docker image rm "$image" >/dev/null' EXIT
docker build -q -t "$image" -f core/Dockerfile core/dist/image
docker run -d --name "$guest" --privileged --cgroupns private --tmpfs /run --tmpfs /tmp \
  -v "$PWD/core/dist/package:/cli:ro" -e container=docker node:26-slim sh -ec '
  if ! test -x /sbin/init; then
    export DEBIAN_FRONTEND=noninteractive
    node /cli/atlas-core.mjs install-docker
    apt-get install -y --no-install-recommends systemd-sysv
    mkdir -p /etc/docker
    echo "{\"storage-driver\":\"vfs\"}" > /etc/docker/daemon.json
    systemctl enable docker.service
  fi
  exec /sbin/init'
inside() { docker exec "$guest" "$@"; }
ready() {
  for i in $(seq 1 180); do
    if inside docker info >/dev/null 2>&1; then return; fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$guest")" != true ]; then break; fi
    sleep 1
  done
  docker logs --tail 20 "$guest"
  inside journalctl -u docker -n 20
  exit 1
}
ready
docker save "$image" | docker exec -i "$guest" docker load
inside node /cli/atlas-core.mjs setup --image "$image" --open >/dev/null
# Give the guest the same local registry and worker as the Plugin exercise.
docker save node:26-slim | docker exec -i "$guest" sh -c 'cat > /tmp/node.tar'
tar cf - node_modules packages/atlas-api/invalid-request.js packages/atlas-{api,client}/{package.json,dist} protocol/{package.json,dist,examples} \
  core/test/docker/{worker,registry}.js core/test/installer/boot-plugin.js package.json | \
  docker exec -i "$guest" tar xf - -C /root
inside sh -c 'cd /root && node core/test/installer/boot-plugin.js'
inside node /cli/atlas-core.mjs boot enable
docker restart "$guest"
ready
inside systemctl is-enabled atlas-core
inside systemctl is-system-running --wait || inside systemctl --failed --no-pager
inside systemctl is-active multi-user.target
inside systemctl is-active atlas-core
inside node /cli/atlas-core.mjs logs | grep 'Core ready'
for i in $(seq 1 20); do
  if inside node /cli/atlas-core.mjs logs | grep '"observed":"accepted"'; then break; fi
  sleep 1
done
inside node /cli/atlas-core.mjs logs | grep '"observed":"accepted"'
inside node /cli/atlas-core.mjs boot disable
