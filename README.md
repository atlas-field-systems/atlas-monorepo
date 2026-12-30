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

## Automated checks

[GitHub Actions](.github/workflows/checks.yml) runs the same 16 checks on every pull request and push to `main`. They cover Protocol, Core and the shared client, the Gateway and rover across networks, both Chrome suites, the Interface build, [all three programs together with fake Assets](test/integration/README.md) in five parts, Docker Plugins, installation and updates, and startup after a restart. Open a failed check and expand the failed step for the test output.

Run these commands in order from the repository root. Use Linux with Node 26, OpenSSL, Chrome, `certutil`, [Docker with the containerd image store](core/docs/installation.md#verification), a [systemd user session with lingering enabled](gateway/README.md#boot-update-and-remove) and [network namespaces](gateway/README.md#check-a-routed-connection).

```sh
npm ci --prefix protocol && npm ci && npm ci --prefix interface
npm --prefix protocol test
npm test
npm --prefix gateway test
bash gateway/test/routed.sh
npm run test:browser
npm --prefix interface run build && npm --prefix interface test
npm run test:integration
docker pull node:26-slim
npm run test:docker
npm run test:installer

# The restart tests use privileged Docker containers.
bash gateway/test/boot.sh
bash core/test/installer/boot.sh
bash core/test/installer/distributions.sh
```
