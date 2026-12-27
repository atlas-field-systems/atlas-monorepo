# Atlas client

This shared TypeScript client uses WebSocket and fetch. The first exercise runs on Node. Its [contract](../../core/docs/api.md#client-library) lives with the Atlas API.

The client connects to Core, checks messages, matches replies and keeps one local picture per connection. It updates related records together before notifying readers. Core decides which records change. The [Atlas Protocol](../../protocol/README.md) defines the shared meanings of Asset records.

The Interface, Gateway, Plugins and direct Simulator operator use this client. The [Fieldlink SDK](../../gateway/docs/fieldlinks.md#fieldlink-sdk) handles the separate boundary between a Gateway and its Fieldlink.

## Read the current picture and trail

After the [Core build](../../core/README.md#first-open-run), use the HTTPS origin printed by Core. Trust the certificate issuer in Node before starting the consumer. Each call to `connect` opens one secure WebSocket and resolves when the snapshot is ready.

```ts
import { connect } from "@atlas-field-systems/client"

const desk = await connect(url, { kind: "interface", name: "Desk", deviceId: "west" })
const [rover] = desk.picture().assets
console.log(rover.reports)
const stop = desk.watchAsset(rover.id, asset => console.log(asset.reports))
const trail = await desk.trail(rover.id)
```

Call `stop()` to remove that watch and `desk.close()` to disconnect. See the [Node exercise](../../core/test/rover.test.js) for registration, reports and matching replies.

## Inspect a late report

```ts
const stopLate = desk.watchLateReport(rover.id, ({ measurement, receivedAt }) => {
  if (measurement.report === "position") console.log(measurement.position, receivedAt)
})
const earlier = await desk.assetAt(rover.id, "2026-12-25T10:00:04.001Z")
```

Core keeps the latest Position, Battery, Camera and each applied Setting independently. For equal measurement times the last accepted value wins. A late report triggers its own watch and leaves the current Asset alone. Call `stopLate()` to unsubscribe.

`assetAt` reads the active Run over HTTPS at the selected UTC millisecond, including reports measured by then and availability changes received by then. Before registration the request returns HTTP 404. Reading history leaves live watches running.

## Register a rover and refresh availability

A Gateway sends the rover's fixed description and initial available Commands together. Only that Gateway can replace the available list. Each listed Command must be in the declaration. An empty list means none are available now. The [two-rover test](../../core/test/declaration.test.js) compares live and fresh views with the attributed Run entries.

```ts
const reply = await gateway.request({
  type: "availability",
  requestId: "refresh-1",
  assetId: "A1",
  availableCommands: ["land"],
})
```

- A local `ValidationError` means the client sent nothing.
- Core replies with the caller's request ID and either `accepted` or `refused`. A refusal includes a reason. Correct the input and send again on the same connection.
- A request that loses its connection throws `TransportError` with the request ID. An `outcome` of `unknown` means Core may have acted. An `outcome` of `unsent` means the client was already offline. Neither is replayed.

## API version mismatch

Gateways receive a `VersionError`. Interfaces automatically retry every second. Pass `{ onVersionMismatch, signal }` as the third argument to `connect` to display the error and let the operator abort while connecting. The error exposes `coreVersion`, `clientVersion` and `update` identifying the component to update.
