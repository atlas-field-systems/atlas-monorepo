# Atlas Gateway

A Gateway connects Assets to Atlas Core. It always talks to Core over IP. On the Asset side, it loads one Fieldlink for one communication method. Even a rover on Core's Wi-Fi connects through a Gateway.

## First build

The Gateway runs on Debian and Ubuntu. It ships with both ends of the IP Fieldlink in TypeScript and can install other Fieldlinks. LoRa and FRLC come later.

A digital Asset can reach the Gateway over a private network, even from another site. Every Asset uses its end of a Fieldlink. For this build the private network controls access to the IP Fieldlink. Asset authentication remains an open question across Fieldlinks. The Gateway still uses its own API key to connect to Core in a normal Run.

## Example setups

- **Rover over Wi-Fi.** Run an IP Gateway on a laptop. When the rover connects, the Gateway registers it with Core and the rover appears in Atlas.
- **Radios in the field.** Plug two radios into the same computer. Run one Gateway for each radio. Each can serve several Assets and has its own connection to Core.
- **Simulation.** Start a temporary IP Gateway in a test and connect 20 simulated Assets. To test a real radio link, configure a simulated rover and its Gateway to use LoRa.

## Design

| Planned folder | Responsibility |
| --- | --- |
| `gateway/` | [Register Assets, map identities, and relay Tasks and reports](docs/gateway.md) |
| `cli/` | [Configure and run Gateways and install Fieldlinks](docs/cli.md) |
| `sdk/` | [Publish the TypeScript interfaces and tests for both ends of a Fieldlink](docs/fieldlinks.md#fieldlink-sdk) |
| `fieldlinks/` | [Keep both ends of each Atlas-maintained Fieldlink together](docs/fieldlinks.md#one-project-per-fieldlink) |

Core owns the [Atlas Protocol](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md) and the [Core side of the connection](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/gateway.md).
