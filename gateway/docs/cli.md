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

The CLI asks for common settings, then the options the Fieldlink declares. IP asks for the path to its private trust file (`--trust`). Use a different file for each Gateway. A radio might need a serial port and frequency. All settings are also available as flags for automation.

All settings governing the connection to Core stay local, including the address, API key and trusted certificates. Admins can change other exposed settings [through Core](gateway.md#remote-management) while the Gateway is online.

Setup checks certificate trust before asking for a key. Use `--ca FILE` for a local Core. Use `--key-file FILE` with a private key file, `--key-file -` for a pipe or `--open` for a local open Run. Keep the key out of shell arguments. Setup saves the CA and key privately in `$ATLAS_HOME/gateways/NAME`. Like Core, the CLI defaults to `ATLAS_HOME=~/.atlas`.

## Saved and temporary Gateways

| Mode | How to run it | How long settings last |
| --- | --- | --- |
| Saved | Use `atlas-gateway setup` to save an instance named `field`. Run `atlas-gateway start field` to start it in the background. Each instance can start at boot. | The Gateway saves changes locally across restarts and Runs. |
| Temporary | Run `atlas-gateway start --fieldlink ip ...` with the remaining settings as flags. It stays in the foreground so a test can stop the process directly. | Settings last until the process stops. |

Run `atlas-gateway stop field` to stop the systemd user service. Setup leaves the service stopped. Start another instance with its own name and trust file to run both at once. Foreground tests can supply `--instance DIR` to reuse a private folder for the Run, Gateway ID, rover assignments and pending reports.

The CLI starts and stops individual Gateways. Both modes run the same software and can share a computer. The [Simulator's run manager](../../simulator/docs/simulator.md#starting-a-run) runs it in an isolated container and supplies Core's address, public CA file and Gateway key.

## Fieldlink installation

IP comes with the Gateway. Planned for #49, installing a package locally with `atlas-gateway fieldlink install @my-org/lora` makes it available during setup on that computer. To use another Fieldlink, start a separate Gateway instance.

## Logs

Use `atlas-gateway logs field` for readable output or `atlas-gateway logs field --json` for the records in the private `gateway.log`. Foreground runs write JSON lines to standard output. Read Gateway logs timestamped in UTC to the millisecond while the Gateway runs or after a Run. The same report ID appears in Asset, Gateway, Core and Interface logs so a person or agent can trace a measurement through to display. Report IDs serve only this purpose.

Reading logs opens no Atlas session. The CLI has no live inspection, history queries or operator controls. People and agents test operator actions through the Interface.

## Updates

Install and update the Gateway manually through its own CLI. Each Atlas system updates independently. There is no central updater, background check, automatic download or automatic restart.

The Gateway must match Core's [Atlas API](../../core/docs/api.md) version exactly. A mismatch prevents connection, shows both versions and identifies what to update. A Core update requires the Admin to [end the active Run](../../core/docs/core.md#between-runs) first. Assets need no Atlas version.
