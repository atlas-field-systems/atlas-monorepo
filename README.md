# Atlas

Atlas brings sensor reports, map exploration and control of field devices into one live picture. The [software rover exercise](gateway/README.md#repeat-the-route-and-send-work) drives Scout through a real Gateway. Open the [Interface](interface/README.md#run-it) during a Run to see the current Position and inspect the trail while the map stays live.

Start with the [system overview](core/docs/systems.md) and [principles](core/docs/principles.md). The [build plan](core/docs/build.md#rehearsals) describes how to rehearse each system as it joins the operation.

| Component | Responsibility |
| --- | --- |
| [Atlas Protocol](protocol/README.md) | Shared Asset types, Commands, Reports, Settings, Observations, units, limits and JSON Schemas |
| [Core](core/README.md) | Shared state, history, permissions, the Atlas API and Plugin management |
| [Gateway](gateway/README.md) | CLI, Fieldlink SDK, IP Fieldlink, software rover and delivery of reports and Tasks |
| [Interface](interface/README.md) | The operator's browser workspace and live map |
| [Playground](playground/README.md) | Change live rover behavior, operators and link conditions while watching Atlas Interface |
| [Simulator](simulator/README.md) | Repeatable missions that test several parts of Atlas together |
| [Atlas client](packages/atlas-client/README.md) | Connection to Core and a local copy of the shared picture |

## Working across systems

Keep each application independently buildable and replaceable. Use the [shared client](packages/atlas-client/README.md) for Core's [Atlas API](core/docs/api.md). Each [Fieldlink](gateway/docs/fieldlinks.md) chooses how to transmit the same information on its network or radio.

When adding an Asset, start with the [Protocol catalogue](protocol/README.md#asset-description). Reuse existing capabilities in any combination. For a new type or capability, follow the [build checks](core/docs/build.md#changing-asset-support).

Start each [task](core/docs/build.md#planning-work) with a goal and a check that demonstrates it. Review and test API changes with the clients in scope. Each system keeps its own release and update process.

## Working with P-Stack

[AGENTS.md](AGENTS.md) points agents to the blueprints and checks. In Codex, use `$verify-atlas` to run an [operator check](.agents/skills/verify-atlas/features/README.md). For a larger change, start the request with `$t3-pstack:poteto-mode` and describe the result you want to see.

> $verify-atlas Check that Scout's live Position keeps updating while I inspect an earlier point. Show what a second browser sees when it joins late.

## Automated checks

[GitHub Actions](.github/workflows/checks.yml) runs the same 19 checks on every pull request and push to `main`. They cover Protocol, Core and the shared client, the Gateway and rover across networks, the Interface build, Playground and browser workflows in three parts, [all three programs together with fake Assets](test/integration/README.md) in five parts, Docker Plugins, installation and updates, and startup after a restart. Open a failed check and expand the failed step for the test output.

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
npm ci --prefix playground && npm --prefix playground run check && npm --prefix playground test
docker pull node:26-slim
npm run test:docker
npm run test:installer

# The restart tests use privileged Docker containers.
bash gateway/test/boot.sh
bash core/test/installer/boot.sh
bash core/test/installer/distributions.sh
```
