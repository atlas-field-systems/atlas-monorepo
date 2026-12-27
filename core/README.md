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

## First open Run

Use Node 24 or newer, npm and OpenSSL. Run from the repository root on Linux.

```sh
npm ci
npm test
npm run exercise
```

The build uses the local Protocol and [API schema](../packages/atlas-api/api.json). The tests start separate TLS servers on ephemeral loopback ports with temporary data folders, fresh certificates trusted by their own Node processes and controlled Run clocks. The exercise regenerates the [recorded example](evidence/01/README.md).

To start Core alone after building, supply an existing data directory and a TLS certificate covering 127.0.0.1. Run this from the repository root with your own paths.

```sh
node --input-type=module <<'JS'
import { readFileSync } from "node:fs"
import { startCore } from "@atlas-field-systems/core"
const core = await startCore({
  data: "./data",
  cert: readFileSync("cert.pem", "utf8"),
  key: readFileSync("key.pem"),
})
console.log(core.url)
JS
```

This checkpoint starts a fresh Run each time. SQLite keeps the Gateway and Asset counters across starts. Active Run recovery, contact tracking and additional report kinds come later.
