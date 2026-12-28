#!/usr/bin/env bash
# Stop Core, the Gateway, the fleet and the page, and take the address down.
systemctl --user stop atlas-interface
tailscale serve --https=8444 off
