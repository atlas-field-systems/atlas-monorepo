# Gateway CLI

Use `atlas-gateway` for local administration and logs. A normal installation runs directly on Debian or Ubuntu without Docker. The examples show planned commands. The CLI supports readable text and structured JSON output.

## Configuration

Install and set up each Gateway locally. Give it a name and Core address. A saved instance stays bound to the Fieldlink you choose during setup. Each instance uses its own Gateway API key in a normal Run. For a local Core, supply its public CA file. A [local open Run](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md#run) needs no key.

The CLI asks for common settings, then the options the Fieldlink declares. IP can ask for a listening address and port. A radio might need a serial port and frequency. All settings are also available as flags for automation.

All settings governing the connection to Core stay local, including the address, API key and trusted certificates. Admins can change other exposed settings [through Core](gateway.md#remote-management) while the Gateway is online.

## Saved and temporary Gateways

| Mode | How to run it | How long settings last |
| --- | --- | --- |
| Saved | Use `atlas-gateway setup` to save an instance named `field`. Run `atlas-gateway start field` to start it in the background. Each instance can start at boot. | The Gateway saves changes locally across restarts and Runs. |
| Temporary | Run `atlas-gateway start --fieldlink ip ...` with the remaining settings as flags. It stays in the foreground so a test can stop the process directly. | Settings last until the process stops. |

The CLI starts and stops individual Gateways. Both modes run the same software and can share a computer. The [Simulator's run manager](https://github.com/atlas-field-systems/atlas-simulator/blob/main/docs/simulator.md#starting-a-run) runs it in an isolated container and supplies Core's address, public CA file and Gateway key.

## Fieldlink installation

IP comes with the Gateway. Installing a package locally with `atlas-gateway fieldlink install @my-org/lora` makes it available during setup on that computer. To use another Fieldlink, start a separate Gateway instance.

## Logs

Read Gateway logs timestamped in UTC to the millisecond while the Gateway runs or after a Run. The same report ID appears in Asset, Gateway, Core and Interface logs so a person or agent can trace a measurement through to display. Report IDs serve only this purpose.

Reading logs opens no Atlas session. The CLI has no live inspection, history queries or operator controls. People and agents test operator actions through the Interface.

## Updates

Install and update the Gateway manually through its own CLI. Each Atlas system updates independently. There is no central updater, background check, automatic download or automatic restart.

The Gateway must match Core's [Atlas API](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md) version exactly. A mismatch prevents connection, shows both versions and identifies what to update. Updating Core requires stopping the Run first. Assets need no Atlas version.
