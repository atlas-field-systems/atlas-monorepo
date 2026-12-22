# Atlas Gateway

A Gateway connects Assets to one Atlas Core over IP. Each Gateway runs one Fieldlink that can serve many Assets. Even a rover on Core's Wi-Fi goes through a Gateway.

Every Gateway sees the full live operation across the field. Only the Gateway that registered a rover can relay work to it or report on its behalf. Core keeps operator identities and administrative data private.

## First build

The first milestone is watching a software rover follow a preset route. The Gateway registers it automatically and forwards its Positions. An operator who joins late sees the rover's current location and can trace its whole route from Core's Run history.

The Gateway runs on Debian and Ubuntu. It ships with both ends of the TypeScript IP Fieldlink for private networks and can load other installed Fieldlinks. LoRa and FRLC come later.

## Example setups

- A laptop runs an IP Gateway for rovers on Wi-Fi and digital Assets at another site on the same private network.
- A computer with two radios runs one Gateway per radio. Each has its own connection to Core.
- A test starts a temporary IP Gateway for 20 simulated rovers. They use the same Fieldlink as physical rovers.

## Design

Start with the [Atlas blueprint](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/systems.md) for how the systems work together.

| Planned folder | Responsibility |
| --- | --- |
| `gateway/` | [Register Assets, relay work and reports, and manage the Gateway](docs/gateway.md) |
| `cli/` | [Install, configure, run and update Gateways locally](docs/cli.md) |
| `sdk/` | [Publish TypeScript interfaces and tests for both ends of a Fieldlink](docs/fieldlinks.md#fieldlink-sdk) |
| `fieldlinks/` | [Keep both ends of each Atlas-maintained Fieldlink together](docs/fieldlinks.md#one-project-per-fieldlink) |

Core owns the [Atlas Protocol](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md) and the [Core side of the connection](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/gateway.md). Asset behavior remains provisional. This blueprint defines what the Gateway and Fieldlink exchange.
