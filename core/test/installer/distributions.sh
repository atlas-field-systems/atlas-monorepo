#!/bin/bash
# Pass local Debian Node and Ubuntu image names. No host Docker socket in either guest.
set -eu
node_image=${1:-node:26-slim}
ubuntu=${2:-ubuntu:24.04}
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
docker run --rm "$node_image" cat /usr/local/bin/node > "$folder/node"
docker run --rm "$node_image" cat /usr/lib/x86_64-linux-gnu/libatomic.so.1 > "$folder/libatomic.so.1"
chmod +x "$folder/node"
for image in "$node_image" "$ubuntu"; do
  docker run --rm -v "$folder:/tools:ro" -v "$PWD/core/dist/package:/cli:ro" "$image" sh -ec '
    . /etc/os-release
    echo "$PRETTY_NAME"
    LD_LIBRARY_PATH=/tools /tools/node /cli/atlas-core.mjs install-docker --json
    docker --version
    dockerd --version'
done
