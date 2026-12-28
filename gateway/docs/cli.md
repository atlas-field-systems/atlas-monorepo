# Gateway CLI

Use `atlas-gateway` for local administration and logs. A normal installation runs directly on Debian or Ubuntu without Docker. The CLI supports readable text and structured JSON output.

## Pack the command

From the repository root with Node 24.5 or newer, run

```sh
npm ci --prefix protocol
npm ci
npm run build
npm --prefix gateway run build
npm pack ./gateway/dist/package
```

Transfer the resulting tarball and follow [Install and set up](../README.md#install-and-set-up). The package includes the shared client and validators. Installation works offline.

## Configuration

Install and set up each Gateway locally. Give it a name and Core address. A saved instance stays bound to the Fieldlink you choose during setup. Each instance uses its own Gateway API key in a normal Run. For a local Core, supply its public CA file. A [local open Run](../../core/docs/api.md#run) needs no key.

The CLI asks for common settings, then the options the Fieldlink declares. IP asks for the path to its private trust file (`--trust`). Use separate trust files for different fleets, or private copies of the same file for Gateways serving the same rovers. A radio might need a serial port and frequency. All settings are also available as flags for automation.

All settings governing the connection to Core stay local, including the address, API key and trusted certificates. Admins can change other exposed settings [through Core](gateway.md#remote-management) while the Gateway is online.

Setup checks certificate trust before asking for a key. Use `--ca FILE` for a local Core. Use `--key-file FILE` with a private key file, `--key-file -` for a pipe or `--open` for a local open Run. Keep the key out of shell arguments. Setup saves the CA and key privately in `$ATLAS_HOME/gateways/NAME`. Like Core, the CLI defaults to `ATLAS_HOME=~/.atlas`.

## Saved and temporary Gateways

| Mode | How to run it | How long settings last |
| --- | --- | --- |
| Saved | Use `atlas-gateway setup` to save an instance named `field`. Run `atlas-gateway start field` to start it in the background. Each instance can start at boot. | The Gateway saves changes locally across restarts and Runs. |
| Temporary | Run `atlas-gateway start --fieldlink ip ...` with the remaining settings as flags. It stays in the foreground so a test can stop the process directly. | Settings last until the process stops. |

Run `atlas-gateway --help` to list commands. Run `atlas-gateway stop field` to stop the systemd user service. Setup leaves the service stopped. Start another instance with its own name and trust file to run both at once. Foreground tests can supply `--instance DIR` to reuse a private folder for the Run, Gateway ID, rover assignments and pending reports.

The CLI starts and stops individual Gateways. Both modes run the same software and can share a computer. The [Simulator's run manager](../../simulator/docs/simulator.md#starting-a-run) runs it in an isolated container and supplies Core's address, public CA file and Gateway key.

## Fieldlink installation

IP comes with the Gateway. To add a trusted local package, run

```sh
atlas-gateway fieldlink install FILE.tgz
atlas-gateway setup
```

The CLI installs offline under `$ATLAS_HOME/fieldlinks`. Setup lists the package alongside IP and asks for its options. Each option also works as a flag in setup and foreground start. The package runs inside the Gateway process. Updating the CLI leaves installed Fieldlinks in place.

See [Cable](fieldlinks.md#write-a-fieldlink) for a working package and the shared check.

## Logs

Use `atlas-gateway logs field` for readable output or `atlas-gateway logs field --json` for the records in the private `gateway.log`. Foreground runs write JSON lines to standard output. Read Gateway logs timestamped in UTC to the millisecond while the Gateway runs or after a Run. The same report ID appears in Asset, Gateway, Core and Interface logs so a person or agent can trace a measurement through to display. Report IDs serve only this purpose.

Reading logs opens no Atlas session. The CLI has no live inspection, history queries or operator controls. People and agents test operator actions through the Interface.

## Updates

Use [boot and update commands](../README.md#boot-update-and-remove) for each installation. `atlas-gateway update FILE.tgz` runs npm offline in the same global prefix. The package changes separately from saved settings, logs and Run data. Each Atlas system updates independently. There is no central updater, background check, automatic download or automatic restart.

The Gateway must match Core's [Atlas API](../../core/docs/api.md) version exactly. A mismatch prevents connection, shows both versions and identifies what to update. A Core update requires the Admin to [end the active Run](../../core/docs/core.md#between-runs) first. Assets need no Atlas version.


## Verification

Run `npm --prefix gateway test` as a user with a systemd user session and lingering enabled. The installed-command tests pack and install offline, use disposable user units and check a replacement build with a different package version. The API mismatch test uses a local TLS WebSocket peer speaking Core’s version reply.

After both builds, `sudo -n bash gateway/test/boot.sh` checks a fresh boot on a Docker engine that allows privileged guests with private cgroups. It uses the local `node:26-slim` image and apt access. Only the disposable guest restarts.

### Technician transcript

The working directory started with the tarball alone. For this open Run, `.local/bin` was first on PATH, ATLAS_HOME was set to a private folder and IP discovery used loopback. The Core and Scout ran separately. The key prompt received a blank line. This walkthrough reinstalled the same package while North was running.

```text
$ npm install -g --offline --prefix .local ./atlas-field-systems-gateway-cli-0.0.0-dev.tgz
added 1 package in 115ms
$ atlas-gateway setup
Gateway name: North
Core HTTPS address: https://127.0.0.1:40613
Core CA file: ../data/ca.pem
Gateway key (Enter for an open Run):
Fieldlink (ip): ip
Gateway trust file: north.trust
North set up
$ atlas-gateway rover-file North --id rover-1 --out scout.rover
Rover file created.
$ atlas-gateway start North
North running
$ atlas-gateway logs North
2026-12-28T06:39:06.481Z listening
2026-12-28T06:39:06.587Z confirmed receivedAt=2026-12-28T06:39:06.584Z forwardedAt=2026-12-28T06:39:06.585Z assetId=A1 reportId=fcbdbbcd-138b-4b13-9a7e-abc2fa2bac6f
2026-12-28T06:39:06.589Z forwarded receivedAt=2026-12-28T06:39:06.585Z forwardedAt=2026-12-28T06:39:06.587Z assetId=A1 reportId=02ea4dfe-cf2e-4507-bc07-6c7b1ddc75f6
$ atlas-gateway boot enable North
Boot startup enabled for North
$ atlas-gateway update ./atlas-field-systems-gateway-cli-0.0.0-dev.tgz
Gateway 0.0.0-dev installed. Restart each Gateway when ready.
$ atlas-gateway stop North
North stopped
$ atlas-gateway start North
North running
$ atlas-gateway stop North
North stopped
[Core ended the Run]
$ atlas-gateway logs North
2026-12-28T06:39:06.481Z listening
2026-12-28T06:39:06.587Z confirmed receivedAt=2026-12-28T06:39:06.584Z forwardedAt=2026-12-28T06:39:06.585Z assetId=A1 reportId=fcbdbbcd-138b-4b13-9a7e-abc2fa2bac6f
2026-12-28T06:39:06.589Z forwarded receivedAt=2026-12-28T06:39:06.585Z forwardedAt=2026-12-28T06:39:06.587Z assetId=A1 reportId=02ea4dfe-cf2e-4507-bc07-6c7b1ddc75f6
2026-12-28T06:39:07.382Z listening
2026-12-28T06:39:07.387Z backlog assetId=A1 gatewayPending=false fieldlinkPending=false
$ atlas-gateway boot disable North
Boot startup disabled for North
$ npm uninstall -g --offline --prefix .local @atlas-field-systems/gateway-cli
removed 1 package in 78ms
```
