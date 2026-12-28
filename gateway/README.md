# Atlas Gateway

A Gateway uses the shared Atlas client library to connect to one Core over IP. Each Gateway runs one Fieldlink that can serve many Assets. Even a rover on Core's Wi-Fi goes through a Gateway.

Every Gateway sees the full live operation across the field. Only the Gateway that registered a rover can relay work to it or report on its behalf. Core keeps operator identities and administrative data private.

## First build

The first milestone is watching a software rover follow a preset route. The Gateway registers it automatically and forwards its Positions. An operator who joins late sees the rover's current location and can trace its whole route from Core's Run history.

The Gateway runs on Debian and Ubuntu. It ships with both ends of the TypeScript IP Fieldlink for private networks and can load other installed Fieldlinks. LoRa and FRLC come later.

## Example setups

- A laptop runs an IP Gateway for rovers on Wi-Fi and digital Assets at another site on the same private network.
- A computer with two radios runs one Gateway per radio. Each has its own connection to Core.
- A test starts a temporary IP Gateway for 20 simulated rovers. They use the same Fieldlink as physical rovers.

## Design

Start with the [Atlas blueprint](../core/docs/systems.md) for how the systems work together.

| Planned folder within Gateway | Responsibility |
| --- | --- |
| `src/` | [Register Assets, relay work and reports, and manage the Gateway](docs/gateway.md) |
| `cli/` | [Install, configure, run and update Gateways locally](docs/cli.md) |
| `sdk/` | [Define and test what the Gateway exchanges with a Fieldlink](docs/fieldlinks.md#fieldlink-sdk) |
| `fieldlinks/` | [Keep both ends of each Atlas-maintained Fieldlink together](docs/fieldlinks.md#one-project-per-fieldlink) |

The Gateway uses the same [Atlas API](../core/docs/api.md) as other clients. Core owns shared state and the [Core side of the connection](../core/docs/gateway.md). The Gateway owns discovery and transport on its subnetwork through its Fieldlink. It relays the Asset's [Protocol capabilities](../protocol/README.md) as declared. The Asset implements them.

## Repeat the first route

From the repository root, run `npm ci` once with Node 24.5 or newer and OpenSSL, then run

```sh
npm --prefix gateway run exercise
```

The exercise starts Core in an open Run, a foreground Gateway and a separate Scout process. It advances Scout's one-second drive interval between checks so the second desk always joins at the second point. All connections are real. It compares both desks and the full trail with Scout's measurements before stopping the programs.

Open `gateway/dist/exercise/` for the rover, Gateway and Core logs, `live.json`, the late desk's `first-picture.json`, the final `trail.json` and a single report across all three logs in `trace.json`.
