# Atlas

Atlas brings sensor reports, map exploration and control of field devices into one live picture. The [software rover exercise](gateway/README.md#repeat-the-route-and-send-work) drives Scout through a real Gateway. A client joining late gets the current Position and can fetch the whole trail. The browser map is part of the Interface design.

This repository contains Atlas Protocol, Core, the shared client, the Gateway, the software rover and the blueprints for every system. Start with the [system overview](core/docs/systems.md) and [principles](core/docs/principles.md). The [build plan](core/docs/build.md#rehearsals) starts with Atlas Protocol JSON examples for owner review, then the standalone package, then Core, then Core with a Gateway and rover.

| Component | Responsibility |
| --- | --- |
| [Atlas Protocol](protocol/README.md) | Shared Asset types, Commands, Reports, Settings, Observations, units, limits and JSON Schemas |
| [Core](core/README.md) | Shared state, history, permissions, the Atlas API and Plugin management |
| [Gateway](gateway/README.md) | CLI, Fieldlink SDK, IP Fieldlink, software rover and delivery of reports and Tasks |
| [Interface](interface/README.md) | The operator's browser workspace and live map |
| [Simulator](simulator/README.md) | Repeatable scenarios and evidence for evaluations |
| [Atlas client](packages/atlas-client/README.md) | Connection to Core and a local copy of the shared picture |

## Working across systems

Keep each application independently buildable and replaceable. Use the [shared client](packages/atlas-client/README.md) for Core's [Atlas API](core/docs/api.md). Each [Fieldlink](gateway/docs/fieldlinks.md) chooses how to transmit the same information on its network or radio.

When adding an Asset, start with the [Protocol catalogue](protocol/README.md#asset-description). Reuse existing capabilities in any combination. For a new type or capability, follow the [build checks](core/docs/build.md#changing-asset-support).

Follow the [rehearsal order](core/docs/build.md#rehearsals). Give each rehearsal one GitHub spec with sub-issues and one integration branch. Review and test API changes with the clients in scope. Each system keeps its own release and update process.

## Integration tests

Run `npm run test:integration` from the root to exercise fake Assets through the IP Fieldlink, Gateway, Core and built Interface in Chrome. See [setup and coverage](test/integration/README.md).
