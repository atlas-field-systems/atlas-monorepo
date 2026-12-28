# Install Core locally

Build on Linux with Node 24 or newer and npm. Run from the repository root. The build stages the CLI with its API and Protocol validators and the image with the installed Linux sharp and libvips binaries. Use a glibc build machine matching the target architecture.

```sh
npm ci --prefix protocol
npm ci
npm run build
npm pack ./core/dist/package
npm install -g ./atlas-field-systems-core-cli-0.0.0-dev.tgz
# As root on Debian or Ubuntu if the machine needs Docker and OpenSSL
atlas-core install-docker
docker build -f core/Dockerfile -t ghcr.io/atlas-field-systems/atlas-core core/dist/image
```

The image uses Node 26 slim. Setup uses the local image. Use `--image NAME:TAG` for a tagged build. No publish or remote operator login is involved. The API remains at 1.

## Set up and run

Use one local account with Docker access and the same `ATLAS_HOME` for every command. It defaults to `~/.atlas`. For startup at boot, use a root-owned installation, Node executable and CLI, and run these commands as root.

```sh
export ATLAS_HOME=/var/lib/atlas
atlas-core setup --port 8443 --data /var/lib/atlas/data --tls /var/lib/atlas/tls --interface https://localhost:9443
atlas-core ca /path/to/public-ca.pem
atlas-core certificate --json
atlas-core start
atlas-core logs
atlas-core boot enable
atlas-core stop
```

- Setup creates a stopped Core and a local Admin named `admin`. Override with `--username NAME`. Supply a private `--password-file PATH` or leave it empty or omitted to get a random password once. Save the output privately. Every command accepts `--json`.
- The example uses the default port and directories. Keep the data and TLS directories separate and private. The CLI saves the installation in `core.json` and creates a container running as the installer. Core sees its data and read-only machine credentials. The CA signing key stays with the CLI.
- Normal mode publishes HTTPS on 127.0.0.1. Add `--address IPV4` for a second local address. Repeat `--interface HTTPS_ORIGIN` for local browser origins. Normal mode also allows the hosted Interface. Normal Plugins reach Core by container name on a dedicated Docker network.
- For a separate test installation, use `atlas-core setup --open` in a fresh home. Core binds only to 127.0.0.1 in the Linux host network namespace. Its Plugins share that namespace. Only run trusted images. Local clients skip authentication.
- If Core crashes, Docker restarts it and Core resumes the same Run. Both `atlas-core stop` and `atlas-core end-run --stop` leave Core stopped.
- Start checks TLS and starts enabled [Plugins](../README.md#manage-local-plugin-installations). Stop preserves the Run and installation. Logs include stdout and stderr from Core and enabled Plugins, plus Core diagnostics. The CLI redacts saved Plugin keys. Docker removes Plugin containers when stopped. Keep secrets out of Plugin output.
- Boot enable installs a systemd unit for one Core on the machine. It runs the same start and stop commands after Docker starts and before Docker shuts down. `atlas-core boot disable` disables future startup.

## Change local settings

Stop Core before editing settings. An active Run can resume afterward with the same accounts, keys, work and CA trust.

```sh
atlas-core stop
atlas-core configure --port 9443 --data /srv/atlas/data --tls /srv/atlas/tls --interface https://localhost:8443 --address 192.168.1.20
atlas-core start
```

Omitted settings stay unchanged. Repeated `--interface` values replace the local origin list. Use `--clear-interfaces` or `--clear-address` to remove local origins or the extra network address. Open mode stays on loopback.

Choose new, separate directories for relocation. The CLI copies the data, including archives and cache, and machine credentials to the requested locations. Existing destinations are refused. The old copies remain private backups and receive no further updates. Start checks the machine certificate against the new address. Configuration keeps the installed image and mode and leaves Core stopped.

## Between Runs

Run these commands locally as the installation owner. Inspection and confirmation use the owner-only Unix socket in the data directory. To inspect or end a Run after an ordinary stop, resume it with `atlas-core start` first.

| Command | Result |
| --- | --- |
| `atlas-core inspect-run` | Lists unfinished Tasks and Plugin Jobs, including pending cancellations. Add `--json` for full records. |
| `atlas-core stop` | Stops Core and Plugins. Start resumes the same Run. |
| `atlas-core end-run` | Archives the Run and immediately starts a fresh one. |
| `atlas-core end-run --stop` | Archives the Run and stops Core and Plugins for maintenance. |

Both forms of Run end show unfinished work and ask you to type `yes`, including with `--json`. Prompts go to stderr. **Ending a Run cannot stop physical motion.** To cancel first, use the Interface and wait for confirmation. The CLI confirms only the Run it showed.

After End Run and stop, choose the changes you need, then start Core explicitly.

```sh
atlas-core update
atlas-core mode open
atlas-core start
```

- `update` pulls the saved Core image reference. For an offline update, use `atlas-core update --image NAME:TAG` with a trusted local Core build. That becomes the saved reference. Use matching API 1 CLI and Core builds. Core never checks for releases or downloads updates on its own. If a Run starts during a requested download, the CLI leaves the running container in place.
- `mode open` keeps the installed image and binds only to loopback. After another End Run and stop, `atlas-core mode normal` restores login and the saved network address. Both commands leave Core stopped. The CLI checks the same active log that Core uses on restart. An ordinary stop keeps that log and blocks both changes.
- Setup and update read the Core image’s `org.atlas.api` label. Start and Plugin commands compare against the installed container’s label and name incompatible Plugins and the component to update. Open mode supplies the installation ID and keeps saved keys private. In normal mode a Plugin without a key stays stopped. Add its key with `atlas-core plugin edit ID --key-file PATH`, then use `atlas-core plugin start ID`.
- The next Run starts with fresh registrations and work. Accounts, keys, TLS trust, map settings and cached tiles persist. Closed logs and uploads stay together under `archives/<Run start>/` in the data directory.

## Trust and recovery

Trust the exported ten-year CA on clients. The local Interface can read the certificate and private key at the paths from `atlas-core certificate --json`. Keep the key local. The one-year certificate covers the hostname, localhost, current IP addresses and the Core container name. Start renews it when those change or 30 days or less remain. `atlas-core certificate renew` replaces it immediately and reloads a running server. The CA stays the same.

Use `atlas-core reset-password USERNAME` for any account or `atlas-core add-admin USERNAME` to add an Admin. Both take the same password option as setup. A running authenticated Core applies the change through an owner-only Unix socket and closes the affected user's sessions. When stopped, the CLI uses the same account functions directly on local SQLite.

## Verification

Run `npm test`, `npm run test:browser`, `npm run exercise` and `DOCKER_SUDO=1 npm run test:docker`. Keep the local `node:26-slim` image available. Omit `DOCKER_SUDO` with direct Docker access.

```sh
DOCKER_SUDO=1 npm run test:installer
sudo -n bash core/test/installer/distributions.sh
sudo -n bash core/test/installer/boot.sh
```

The [installer exercise](../test/installer/core.test.js) packs and installs the CLI offline, builds a unique image, uses loopback ports and checks real clients, a Plugin, logs, keys, recovery and certificate changes. It adds a disposable Docker bridge and presents a short-lived certificate to trigger renewal.

The [maintenance exercise](../test/installer/maintenance.test.js) also runs with `test:installer`. To repeat it alone after building, run `DOCKER_SUDO=1 node --test core/test/installer/maintenance.test.js`. It uses two loopback registries, a packed CLI, Docker Core and Plugins, and real shared clients. It checks registry traffic and Docker commands during the lifecycle. The release fixture is another image of the current build with a distinct label. A seeded cache tile checks offline reuse. This exercise does not test a published release or a data migration.

The [distribution exercise](../test/installer/distributions.sh) needs x86-64, Debian-based Node 26 slim, Ubuntu 24.04 and apt network access. It verifies both Docker binaries in each disposable guest. The [boot exercise](../test/installer/boot.sh) requires a Linux test engine allowing a privileged guest with private cgroups. It restarts the guest's systemd and nested Docker daemon and checks automatic Core startup and an accepted Observation from an enabled Plugin. It uses no host Docker socket inside the guest. In the Debian 13 guest, systemd reported a failed kernel-module loader. Docker, Core and the Plugin worked after guest restart. A physical machine reboot remains untested. Neither exercise installs host packages or changes host boot settings.
