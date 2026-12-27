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

The build uses the local Protocol and [API schema](../packages/atlas-api/api.json). The tests start separate TLS servers on ephemeral loopback ports with temporary data folders, fresh certificates trusted by their own Node processes and controlled Run clocks. The exercise writes fresh frames, trail, Run entries and diagnostics to `core/dist/exercise/`. The [original checkpoint](evidence/01/README.md) stays intact. Its measured entries included report IDs. Core now writes those IDs only to the separate `diagnostics.log` for tracing. The Run log still records the Asset, Gateway, measurement and receipt times.

## Inspect late reports

The [report checks](test/reports.test.js) show live and historical views one millisecond apart. Compare the late WebSocket update and HTTPS state reply there with `LateReport`, `AssetState`, `ReportRequest` and `Measured` in the [API schema](../packages/atlas-api/api.json). The Position trail and current Asset updates keep their original shapes. See the [shared client](../packages/atlas-client/README.md#inspect-a-late-report) for watches and historical reads.

Run the [browser consumer](test/browser/consumer.js) separately with `npm run test:browser`. On Linux it uses sandboxed headless Chrome at `/usr/bin/google-chrome-stable` (override with `CHROME_PATH`) and `certutil` from `libnss3-tools` to trust the fixture certificate in a temporary home. Node tests run without either tool.

## Start Core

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

This checkpoint starts a fresh Run each time. SQLite keeps the Gateway and Asset counters across starts. Active Run recovery and contact tracking come later.
