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

This checkpoint starts a fresh Run each time. SQLite keeps the Gateway, Asset and Task counters across starts. Restoring a Run after Core restarts comes later.

## Recover contact

The [contact checks](test/contact.test.js) use isolated TLS connections. The timeout check drops heartbeat traffic in each direction after two exchanges and measures silence in real time. The retry check advances timers while the original Gateway connection survives. The [browser check](test/browser/consumer.test.js) drops the live connection and advances Chrome's clock through a retry.

The [API schema](../packages/atlas-api/api.json) stays at version 1 until release.

- Both sides use `Heartbeat` over the live socket. Only a heartbeat resets the five-second timer after identification. Core updates the Gateway's last contact in the live picture. The Run records `Connected` and Core's `Disconnected` decision once per session.
- In an open Run, `GatewayConnect.gatewayId` resumes an existing registration. WebSocket close code 4009 means the previous connection is still live. Code 4004 means the ID is unknown. Neither creates a registration.
- `GatewayRecord` uses Protocol's contact and health definitions. Protocol's full Gateway requires health and a Fieldlink on arrival. Here the Gateway can connect before it reports health. The API omits unknown health and leaves Fieldlink details for management.
- `HealthRequest`, `ContactRequest` and `BacklogRequest` use the existing accepted and refused replies. Core records changes to health, verdict and per-Asset catch-up with the reporting Gateway and receipt time. Historical Asset reads apply the saved verdict unless the Gateway was disconnected at the selected instant.

See the [client recovery guide](../packages/atlas-client/README.md#recover-a-connection) for the caller's responsibilities.

## Request work offline

The [work checks](test/work.test.js) exercise [API version 1](../packages/atlas-api/api.json) with independent TLS clients. The [client examples](../packages/atlas-client/README.md#queue-work-and-request-pause) show how to compare requested and applied pause.

- An open Run Interface sends a `CommandRequest` with a Protocol Command. Core checks registration, support and explicit altitude against the declared ceiling. Availability and contact never expire pending work. A `TaskAccepted` reply identifies the Task. One update contains the pending Task and the Asset with its entire wanted queue.
- A `SettingRequest` carries a Protocol AssetSetting. A request updates only the requested value. The owner's latest applied Setting report remains independent. Historical Asset reads include the requests effective at that instant.
- Core appends `TaskRequested`, `CommandRefused` and `SettingRequested` with actor and decision time. The open Run device ID credits each Task. A refused Command targeting an unknown Asset stays in the log. Registered Assets expose accepted and refused decisions in order through `WorkHistory` at `GET /runs/{run}/assets/{assetId}/work`.
- Protocol Task requires creator attribution. The API's `OperationalTask` selects ID, Asset, Command, execution and creation time for Gateways. The same projection applies to snapshots, updates and HTTPS. Work history defaults to this view. A live Interface snapshot supplies a random bearer token for attributed history, revoked on socket close and redacted from exercise captures. This is local open Run identification. Any local program can connect as an Interface.
- Protocol Command excludes invalid inputs such as a move missing longitude. For recognizable malformed wire Commands, `AttemptedAction` retains the Command name and representable input fields with the exact refusal reason. Unknown extra values stay out of the log. Local validation failures never reach Core.

A fresh registration always starts empty, including when a rover returns to a previous Gateway. A same-Run Gateway restart uses the saved Gateway ID and the registrations in its snapshot. Queue confirmation and execution are still pending implementation.
