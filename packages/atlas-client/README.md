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

## Recover a connection

Read `client.status()` or subscribe with `client.watchStatus(callback)`. Each watch returns an unsubscribe function.

- `live` means the complete snapshot is ready. Asset and Gateway watches see the replacement records together. Late report watches continue on the same client.
- `stale` keeps local reads available. An established client retries every second with its original identity, including while Core still sees the previous Gateway connection. It queues and replays nothing.
- `closed` stops retries. Call `client.close()` to stop even during an outage.

Use `client.watchGateway(id, callback)` to follow contact, last contact time and reported health. Check each measurement's `measuredAt` for its age. A radio fault can coexist with a live Gateway connection.

The client remembers the assigned Gateway ID across retries. A new process can supply the saved `gatewayId` to `connect` in the same open Run. On return, the Gateway sends fresh availability for its Assets using the [availability request](#register-a-rover-and-refresh-availability). Read current values from the Fieldlink. The client cannot infer them from its stale copy.

Only the registering Gateway sends Asset verdicts and backlog updates. Example requests for an online Gateway with older reports waiting at its Fieldlink follow.

```ts
await gateway.request({ type: "health", requestId: "h1", health: "healthy" })
await gateway.request({ type: "contact", requestId: "c1", assetId: "A1", status: "yes" })
await gateway.request({
  type: "backlog", requestId: "b1", assetId: "A1",
  gatewayPending: false, fieldlinkPending: true,
})
```

Send the newest measurements first, then the missing earlier ones. Send both backlog flags together for each Asset. Only two false values clear its `catchingUp` flag. Contact starts unknown and follows the Gateway's yes or no verdict. While the Gateway is offline, Core shows no and keeps the verdict for its return.

## Queue work and request pause

An online Interface can queue work for an offline Asset. Core keeps accepted Tasks pending for the Run. Each Asset watch sees the full wanted order with the corresponding Tasks already readable.

```ts
const result = await desk.request({
  type: "command", requestId: "move", assetId: "A1",
  action: { command: "move-to", position: { latitude: 35, longitude: -81 } },
})
if (result.type === "accepted" && "taskId" in result) {
  console.log(desk.task(result.taskId))
  desk.watchTask(result.taskId, task => console.log(task.execution))
}
await desk.request({
  type: "setting", requestId: "hold", assetId: "A1",
  setting: { setting: "pause", value: true },
})
const asset = desk.asset("A1")
console.log(asset?.requestedSettings.pause, asset?.reports.find(r => r.report === "setting"))
console.log(await desk.workHistory("A1"))
```

Send false to resume. Both requests preserve the queue. Work history lists each accepted Task and each refused Command with Core's decision time and refusal reason. The client uses the live Interface's authorization for attributed HTTPS history.

Gateways can inspect every Task without creator information. Read `gateway.delivery(assetId)` after connecting and on Asset changes for the ordered Tasks and requested Settings. It returns a current snapshot only for the live registering Gateway. The Gateway reconciles that snapshot with its Fieldlink when contact returns. Reading it never confirms delivery.

On restart, supply the saved `gatewayId` and reuse the Asset IDs in the snapshot. While the old connection survives, `connect` waits and retries once per second. Pass an AbortSignal through the options to stop waiting. An unknown ID still fails.
