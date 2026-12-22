# Atlas

Atlas brings sensor reports, map exploration and control of field devices into one live picture. The first milestone is a software rover following a route. Open the map five minutes late and you can see both where the rover is and the trail it took to get there.

This repository contains the blueprints. Start with the [system overview](core/docs/systems.md), [principles](core/docs/principles.md) and [build plan](core/docs/build.md).

| Component | Responsibility |
| --- | --- |
| [Atlas Protocol](protocol/README.md) | Shared Asset types, Commands, Reports, Settings, units and limits |
| [Core](core/README.md) | Shared state, history, permissions, the Atlas API and Plugin management |
| [Gateway](gateway/README.md) | Fieldlinks, Asset registration and delivery of reports and Tasks |
| [Interface](interface/README.md) | The operator's browser workspace and live map |
| [Simulator](simulator/README.md) | Repeatable scenarios and evidence for evaluations |
| [Atlas client](packages/atlas-client/README.md) | Connection to Core and a local copy of the shared picture |

## Working across systems

Keep each application independently buildable and replaceable. Use the [shared client](packages/atlas-client/README.md) for Core's [Atlas API](core/docs/api.md). Each [Fieldlink](gateway/docs/fieldlinks.md) chooses how to transmit the same information on its network or radio.

When adding an Asset, start with the [Protocol catalogue](protocol/README.md#asset-description). Reuse existing capabilities in any combination. For a new type or capability, follow the [build checks](core/docs/build.md#changing-asset-support).

Plan a build in one GitHub issue with sub-issues for the work. Use one integration branch for the build. Changes to an API and its clients can be reviewed and tested together. Each system keeps its own release and update process.
