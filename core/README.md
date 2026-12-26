# Atlas Core

Core keeps the shared picture of a field operation. Open Atlas halfway through a Run and you can see where a rover is, follow its trail back to the start and inspect what it was doing at any point.

## Blueprint

Start with the [principles](docs/principles.md) and [build plan](docs/build.md). The [Atlas blueprint](docs/systems.md) describes how Core, Gateway and Interface work together.

| To understand | Read |
| --- | --- |
| Live state, history, Tasks, access and archives | [Core](docs/core.md) |
| Asset types, capabilities, limits and units | [Atlas Protocol](../protocol/README.md) |
| Shared records, requests, live updates and version checks | [Atlas API and client library](docs/api.md) |
| Registration, delivery and remote management | [Gateway and Core](docs/gateway.md) |
| Sessions, operator actions and hosting | [Interface and Core](docs/interface.md) |
| Background work and Plugin Jobs | [Plugins](docs/plugins.md) |

The [Gateway](../gateway/README.md), [Interface](../interface/README.md) and [Simulator](../simulator/README.md) each have their own blueprint.
