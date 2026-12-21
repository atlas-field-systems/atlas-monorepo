# Atlas Core

Core keeps the shared picture of a field operation. It accepts reports from Assets through Gateways, sends work back and keeps the history of each Run. The Interface can show where a rover is, where it has been and where it was asked to go.

## Blueprint

Start with [principles](docs/principles.md) and the [build plan](docs/build.md).

- [Systems](docs/systems.md) shows how Core fits with the other Atlas repos.
- [Core](docs/core.md) covers the Run log, Tasks, accounts and the shared picture.
- [Protocol](docs/protocol.md) defines the facts and messages the systems share.
- [Gateway](docs/gateway.md), [Interface](docs/interface.md) and [Plugins](docs/plugins.md) describe each connection to Core.

The [Gateway](https://github.com/atlas-field-systems/atlas-gateway), [Interface](https://github.com/atlas-field-systems/atlas-interface) and [Simulator](https://github.com/atlas-field-systems/atlas-simulator) each have their own blueprint.
