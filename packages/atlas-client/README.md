# Atlas client

Use the same [Atlas API client](../../core/docs/api.md#client-library) in Node and the browser. The [Fieldlink SDK](../../gateway/docs/fieldlinks.md#fieldlink-sdk) handles the separate connection between a Gateway and its Assets.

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

## Follow the whole picture

`watchPicture` calls you once with the current picture ready, then once after each complete update or replacement snapshot. This includes new Assets, reconnects and the first picture of a new Run. Read the picture inside the callback. Use `watchStatus` separately for loss of contact.

```ts
const stop = desk.watchPicture(() => {
  draw(desk.picture())
})
```

Call `stop()` when the page closes.

Use `desk.current` to compare updates. Each read-only list keeps its identity until Core sends records for that list or replaces the snapshot. Missing lists are empty. `desk.picture()` gives you fresh arrays in the API shape.

Use `desk.send({ type: "service" })` to let the client assign a request ID, or `desk.request({ type: "service", requestId: "check" })` to supply your own. Both return the same Core reply type.

## Inspect a late report

```ts
const stopLate = desk.watchLateReport(rover.id, ({ measurement, receivedAt }) => {
  if (measurement.report === "position") console.log(measurement.position, receivedAt)
})
const earlier = await desk.assetAt(rover.id, "2026-12-25T10:00:04.001Z")
```

Core keeps the latest Position, Battery, Camera and each applied Setting independently. For equal measurement times the last accepted value wins. A late report triggers its own watch and leaves the current Asset alone. The same watch receives [Positions too far ahead of Core](../../core/docs/api.md#reports). Call `stopLate()` to unsubscribe.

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

Gateways can inspect every Task without creator information. Read `gateway.delivery(assetId)` after connecting and on Asset changes for the ordered Tasks and requested Settings. It returns a current snapshot only for the live registering Gateway. A Task last reported running can still be wanted after it leaves the confirmed queue. Unless it is the current running Task, `delivery` leaves it out of `tasks` and still includes any cancellation. The Gateway reconciles that snapshot with its Fieldlink when contact returns. Reading it never confirms delivery.

On restart, supply the key in a normal Run or the saved `gatewayId` in an open Run and reuse the Asset IDs in the snapshot. While the old connection survives, `connect` waits and retries once per second. Pass an AbortSignal through the options to stop waiting. An unknown ID still fails.

## Follow confirmed work

With two pending Tasks, the Interface can change the complete wanted order. The registering Gateway relays what the Asset actually reports.

```ts
await desk.request({
  type: "reorder", requestId: "sort", assetId: "A1", wantedQueue: ["T2", "T1"],
})
await gateway.request({
  type: "queue", requestId: "confirm", assetId: "A1", reportId: "q1",
  queue: { effectiveAt: "2026-12-25T10:00:10.000Z", taskIds: ["T1", "T2"] },
})
console.log(desk.queueDiffers("A1"))
await gateway.request({
  type: "task", requestId: "start", assetId: "A1", reportId: "t1",
  update: { taskId: "T1", state: "running", eventTime: "2026-12-25T10:00:11.000Z" },
})
const { asset, tasks } = await desk.stateAt("A1", "2026-12-25T10:00:10.500Z")
```

Read `queueDiffers` inside an Asset watch to compare the current orders after each update. An unreported queue has no confirmed IDs. All related Tasks are already readable when either watch fires. Reorder only pending and queued Tasks. Keep every other ID in its current place in the wanted queue.

Send another running update to change the reason. Report done, failed or cancelled for an Asset outcome. Failure requires a nonblank reason.

Use `stateAt` for the Asset and its Tasks together, or `assetAt` for just the Asset. `workHistory` keeps the original accepted Task and lists reorders, raw queues and execution reports in event order with their original timestamps. Only Interfaces receive creator and reorder requester IDs.

Watch the Asset for contact changes. When `asset.staleWork` is present, both queues are stale. Read `asset.staleWork.taskIds` for every unfinished Task, including any outside both queues. A displaced Task can still say `running` in its last execution. Use `asset.running?.taskId` to identify the current Task. Returning contact clears the marker without settling work.

## Cancel and replace work

An Interface can cancel a Task or submit a replacement for all unfinished work on one Asset.

```ts
await desk.request({ type: "cancel", requestId: "stop", taskId: "T1" })
const replacement = await desk.request({
  type: "command", requestId: "replace", assetId: "A1",
  action: { command: "return-home" }, doItNow: true,
})
console.log(replacement, desk.outstandingCancellations("A1"))
```

An accepted replacement returns its Task ID. Read the new order and cancellation requests together inside a watch. The outstanding list includes Tasks outside the queues. Each Task's `cancellation` shows the latest request time and, for Interfaces, requester. After confirmation it also shows who confirmed the outcome and when. Inspect `execution.state` for the actual result. Work history retains each decision and the original pending Tasks.

The owning Gateway reads `delivery(assetId).cancellations` when present before forwarding wanted work. For a Task it knows never reached the Fieldlink, drop both messages and send the first request below. For work handed off, report the handoff with the second request, forward any cancellation and relay the Asset's eventual Task update.

```ts
await gateway.request({ type: "confirmUnsent", requestId: "drop", assetId: "A1", taskId: "T1" })
await gateway.request({ type: "handoff", requestId: "sent", assetId: "A1", taskId: "T2" })
```

If handoff is uncertain, await the Asset's outcome. Pending work may already be on its way.

## Inspect and end a Run

**Ending a Run cannot stop physical motion.** An Admin can inspect the entire Run over the live connection.

```js
const reply = await desk.request({ type: "inspectRun", requestId: "review" });
if (reply.type === "accepted" && "inspection" in reply) {
  const { run, warning, unfinished } = reply.inspection;
  console.log(run, warning, unfinished);
}
```

Each unfinished Task shows its latest execution, even when absent from both queues. Check `execution.cancelRequested` for outstanding cancellations. Use the separate [cancel request](#cancel-and-replace-work) and watch the Task or inspect again to follow confirmation.

After an explicit decision, send `desk.request({ type: "endRun", requestId: "end", run })` with the reviewed Run ID. Core can accept with unfinished work. Connections close and open Run clients retry with a fresh snapshot.

Open Gateway retries include the last Run and Gateway ID. In open mode a new Gateway process can supply both `previousRun` and `gatewayId` to `connect`. A Core restart within the same Run preserves the registration. When the Run changes, Core assigns a new Gateway ID. Discard buffered reports for the old Run and register Assets again. Core rejects old Asset and Task IDs. Keep original IDs on buffered reports so they remain tied to their registration.

## Sign in to a normal Run

Use one login per device. The browser keeps the bearer token in tab session storage under the Core origin. It survives reload. In Node, keep the token returned by `login` and pass it as the third argument to `resume` and the second to `logout`. The optional fourth argument to `resume` accepts the same `onVersionMismatch` and `signal` options as `connect`.

```ts
import { login, resume, logout } from "@atlas-field-systems/client"

await login(url, username, password)
const desk = await resume(url, "West tablet")
const presence = await desk.request({ type: "devices", requestId: "who" })
if ("devices" in presence) console.log(presence.devices)
await logout(url)
```

After reload call `resume` directly. Each connection uses a fresh single-use ticket. `desk.close()` closes the socket and leaves the login available. An invalid session raises `AuthenticationError` on resume. A revoked live connection reports `closed`. Sign in again after logout, an Admin disconnect, an account change, Core restart or Run end.

Operators and Admins can inspect devices. An Admin sends `disconnectDevice` with `deviceId` from the selected record's `id`. Names can repeat. Use `desk.request` with a unique request ID for each account action.

Signed-in users can change their own password. Admins can list, create and delete accounts, reset passwords and change roles. See the [account request schema](../atlas-api/schema.ts) for the exact fields.

Role values are `observer`, `operator` and `admin`. Core lowercases usernames and retains them on past work.

## Use a Gateway key

A signed-in Admin issues a key once. Transfer it privately to the Gateway and store it there. A label helps the Admin recognize the key. The Gateway supplies its own display name.

```ts
const issued = await desk.request({
  type: "createKey", requestId: "issue", kind: "gateway", label: "North vehicle"
})
if (issued.type === "accepted" && "key" in issued) {
  const north = await connect(url, { kind: "gateway", name: "North", key: issued.key })
  const owned = north.gateway(north.session.id)?.assetIds
}
```

The client uses the key on both transports. Reconnect with the same key to recover the same Run’s Assets and work. Reuse the IDs in the snapshot. After Run end the client automatically joins with a fresh registration.

```ts
const list = await desk.request({ type: "listKeys", requestId: "list" })
if (issued.type === "accepted" && "metadata" in issued) {
  await desk.request({ type: "revokeKey", requestId: "remove", keyId: issued.metadata.id })
}
```

The list contains metadata only. `programId` names the Gateway or Plugin that used a key in this Run. A rejected key raises `AuthenticationError` on initial connection. Revocation moves a connected client to `closed` and stops retries. A different key starts a new registration even with the same name.

## Review an outage

On a same-Run reconnect the Interface client sets `outage` before notifying watches. It measures `durationMs` from marking the picture stale until the replacement snapshot arrives. The count includes connection events, including the device's own loss and return. Initial connections and a new Run have no outage summary.

```ts
desk.watchStatus(status => {
  if (status === "live" && desk.outage) {
    const { durationMs, count } = desk.outage
    console.log(durationMs, count)
  }
})

const gap = desk.outage
if (gap) {
  const missed = await desk.activity(gap)
  const earlier = await desk.activity({ run: gap.run, after: 0, through: gap.after })
}
const reply = await desk.request({ type: "service", requestId: "status" })
if ("status" in reply) console.log(reply.status)
```

Save the summary to retrieve that exact interval while new work arrives. `desk.activity()` requests the whole active feed. `desk.activityCount` gives the latest count seen on the live connection. See [Core's range and metric definitions](../../core/README.md#review-activity-and-service-status).

## Manage an online Gateway

For a Gateway restart, save the Run and `managementId` before stopping. [Reconnect as the same Gateway](#recover-a-connection) and send `managementResult` with that ID if the Run is unchanged. Core keeps the request `relayed` while the Gateway is away, never resends it and accepts one result.

For edits and Fieldlink restarts, report the result on the current connection. A disconnect closes these requests as `unknown`. A Core restart or Run end closes all outstanding requests as `unknown`.

Supply `restartGateway` and `applyLocally` in the Gateway. Return the confirmed value for an edit, success alone for a restart or a failure with a reason. Only advertise nonsecret, remotely editable settings.

```js
const stop = gateway.watchManagement(async ({ managementId, action }) => {
  if (action.type === "restart" && action.target === "gateway") {
    return restartGateway(gateway.run, managementId)
  }
  const outcome = await applyLocally(action)
  await gateway.request({ type: "managementResult", requestId: managementId, managementId, outcome })
})
await gateway.request({
  type: "gatewayDetails", requestId: "details",
  details: {
    health: "healthy",
    settings: {
      diagnosticInterval: { description: "Diagnostic interval", value: 5, unit: "s", requiresRestart: false }
    },
    fieldlink: {
      type: "ip",
      diagnostics: { roundTripTime: { description: "Round trip", value: 18, unit: "ms" } },
      settings: { listenPort: { description: "Incoming port", value: 7400, requiresRestart: true } }
    }
  }
})
```

An Admin can request an edit or use `{ type: "restart", target: "fieldlink" }` as the action. Either action can target `gateway` or `fieldlink`. Read confirmed values through `gateway(id)` or `watchGateway`. Acceptance means Core relayed the request. Check activity again when its count advances for the final outcome.

```js
const reply = await admin.request({
  type: "manageGateway", requestId: "interval", gatewayId: "G1",
  action: { type: "edit", target: "gateway", setting: "diagnosticInterval", value: 10 }
})
if (reply.type === "accepted") {
  const events = (await admin.activity()).filter(e =>
    e.type === "management" && e.managementId === reply.managementId)
  console.log(events.at(-1).outcome)
}
```

Example outcomes are `{ status: "succeeded", value: 10 }`, `{ status: "succeeded" }` and `{ status: "failed", reason: "Port occupied" }`. A restart flag describes the setting. Restart requires its own request. Call `stop()` to remove the listener.

## Follow one Observation thread

```ts
const latest = desk.observation("A1", 12)
const stopThread = desk.watchObservation("A1", 12, ({ measurement, region }) => {
  console.log(measurement.observedAt, region.outline, region.height)
})
const sightings = await desk.sightings("A1", 12)
```

The watch follows replacements of the current sighting. The HTTPS read returns all sightings in observed order. Use `watchLateReport("A1", ...)` to fill earlier gaps while the thread stays open. A late Observation includes its region. Call `stopThread()` to unsubscribe.

After reconnecting, a Gateway can request `{ type: "resumeAsset", requestId: "resume", assetId: "A1" }` for its own Asset. The accepted reply includes the Asset ID and highest thread number Core has seen. See the [Core contract](../../core/README.md#follow-observation-threads).

After the full wedge arrives, terrain can shorten it or, when the sighting includes elevation and its margin, narrow it to the ground the sensor could see. Replace the outline for that source, thread and observed time when the updated sighting reaches `watchObservation` (current) or `watchLateReport` (earlier). The measurement and receipt time stay the same.

## Shared map features

Operators, Admins and Plugins use `request` with a complete drawing. For example, after checking that the creation reply was accepted, use its ID to watch and replace the drawing.

```js
const feature = {
  label: "North entrance",
  colour: "green",
  geometry: { type: "Point", coordinates: [-77.0365, 38.8984] },
};
const reply = await client.request({ type: "createFeature", requestId: "pin", feature });
if (reply.type === "accepted" && "featureId" in reply) {
  const { featureId } = reply;
  const stop = client.watchFeature(featureId, render);
  render(client.feature(featureId));
  await client.request({
    type: "replaceFeature", requestId: "edit", featureId,
    feature: { ...feature, note: "Pedestrian access" },
  });
  await client.request({ type: "deleteFeature", requestId: "remove", featureId });
  const changes = await client.featureHistory(featureId);
  stop();
}
```

Read `picture().features ?? []` for all current records. A record with `deletedAt` marks a deletion. Watches run after the local picture changes. History includes every accepted revision in order. Interfaces and Plugins see creator attribution and the actor for each change. Gateways see drawing details and times only.

## Files

Read `client.picture().objects` or `client.object("F1")` for metadata. Use `client.watchObject("F1", callback)` for the complete record after each change. Only a snapshot or update changes the local picture. Any role, including Observer, can download a live file as a `Uint8Array`.

```ts
const reply = await client.upload(
  { requestId: "log", name: "battery.csv", note: "Start of Run" },
  new TextEncoder().encode("volts\n12.3\n"),
)
if (reply.type === "accepted") {
  const { objectId } = reply
  const bytes = await client.download(objectId)
  await client.request({ type: "replaceFileNote", requestId: "edit", objectId, note: "Reviewed" })
  await client.request({ type: "deleteFile", requestId: "remove", objectId })
}
```

Operators, Admins and Plugins can upload, replace any note or delete any file. Omit the replacement note to clear it. Deletion leaves a record with `deletedAt` and ends download access. Interface activity includes each change and its actor.

A Gateway uploads with an additional `assetId` for an Asset registered through that Gateway. Every Gateway sees the upload time and any Asset credit without operator identities. The client handles the connection's upload credential and never retries an upload automatically.

## Connect a Plugin

Use a Plugin key in a normal Run. For an open Run replace `key` with the stable `installationId` saved locally. The name is display text. The client retries a busy registration, resumes watches and joins a new Run automatically. Read the current ID and highest registered thread again after each reconnect.

```js
const feed = await connect(url, { kind: "plugin", name: "Search", key });
const sourceId = feed.session.id;
await feed.request({
  type: "observe", requestId: "first", reportId: "sensor-42",
  measurement: { ...observation, sourceId, thread: feed.lastThread + 1 },
});
```

Use a complete [Protocol Observation](../../protocol/examples/observations.json). Allocate subsequent thread numbers locally. `lastThread` describes the latest registration snapshot. Use `watchObservation`, `watchLateReport` and `sightings` with the P ID. File and feature requests work without Asset control.

Read contact with `client.plugin(id)` or subscribe with `client.watchPlugin(id, callback)`. An Admin can grant or withdraw control for a registered Plugin.

```js
await admin.request({
  type: "setPluginControl", requestId: "grant", pluginId: sourceId, mayCommandAssets: true,
});
```

Set the value to `false` to withdraw it. Admins and the affected Plugin can read `mayCommandAssets(id)` and subscribe with `watchPluginControl(id, callback)`. The watch receives the Plugin ID and current boolean together. Core checks the permission on every control request.

## Plugin Jobs

Pass [Job declarations](../../protocol/examples/plugin.json) as `pluginJobTypes` when connecting a Plugin. Read the initial snapshot and watch assignments without knowing their IDs. The watch also receives restored records after reconnect. Check the state and cancellation request before resuming work.

```js
const worker = await connect(url, { kind: "plugin", name: "Search", key, pluginJobTypes });
worker.watchAssignedJobs(handleJob);
for (const job of worker.picture().jobs ?? []) {
  if (job.pluginId === worker.session.id) handleJob(job);
}
```

Operators, Admins and other Plugins can request work and ask it to stop. Use the current Plugin ID and the complete options from its declaration. For the ongoing point example, the options object is empty.

```js
const reply = await desk.request({
  type: "startJob", requestId: "monitor", pluginId, jobType: "watch-entrance",
  target: { type: "Point", coordinates: [-77.038, 38.897] }, options: {},
});
if (reply.type === "accepted" && "jobId" in reply) {
  const { jobId } = reply;
  show(desk.job(jobId));
  desk.watchJob(jobId, show);
  await desk.request({ type: "cancelJob", requestId: "stop", jobId });
}
```

Only the assigned Plugin confirms execution. Send `worker.request({ type: "reportJob", requestId, jobId, state, eventTime })` with a UTC millisecond timestamp. Report running before done. A Plugin can also report cancelled or failed directly from pending. Include a nonblank `reason` for failure. See [Core's Job rules](../../core/README.md#plugin-jobs).

### Working results

Include an optional `answer` in a Job state report. Watch the Job for its latest answer and `resultCount`. The assigned Plugin can replace the entire list over HTTPS until the Run ends, even after reporting done.

```ts
await worker.replaceJobResults(jobId, {
  requestId: "entrances",
  results: [{
    label: "North entrance", colour: "green",
    geometry: { type: "Point", coordinates: [-77.0365, 38.8984] },
  }],
});
```

Every role can fetch the current list. Operators and Admins can save a selected result to the shared map. Use the returned value so Core can check that the selection still exists.

```ts
const [result] = await desk.jobResults(jobId);
if (result) {
  const reply = await desk.request({ type: "saveJobResult", requestId: "save", jobId, result });
  if (reply.type === "accepted" && "featureId" in reply) show(desk.feature(reply.featureId));
}
```

## Maps and ground heights

All connected roles can read credits, XYZ tiles and ground heights over HTTPS. Render each provider's credit links with the map. Coordinates use WGS84 degrees. The shared client returns tile bytes as `Uint8Array`.

```js
const { tiles, terrain } = await client.mapInfo();
const credits = [...tiles.credits, ...terrain.credits]; // { name, url }[]
const roads = await client.vectorTile(12, 2144, 1433);
const surface = await client.terrainTile(18, 137261, 91774);
const metres = await client.heightAt({ latitude: 47.4, longitude: 8.5 });
```

Admins use `await client.mapProviders()` to read the selected provider IDs and each one's `keySet` boolean. An accepted write returns that view in `providers`. A refusal gives a reason. Both echo your request ID. Omit a key to retain it, send a string to replace it or send `null` to clear it. Both available providers work without keys.

```js
await client.setMapProviders({
  requestId: "maps",
  selection: {
    tiles: { provider: "openfreemap" },
    terrain: { provider: "mapterhorn" },
  },
});
```

## Offline operating area

All roles can read `client.picture().area` and watch changes. The field is absent until an Admin selects a rectangle. A successful reply confirms selection. Wait for `ready` before going offline.

```js
const stop = client.watchArea(({ outline, status, percent }) => {
  console.log(outline, status, percent);
});

// Admin only
const reply = await client.request({
  type: "selectArea",
  requestId: "west",
  outline: { west: 8.5, east: 8.501, south: 47.4, north: 47.401 },
});
```

Call `stop()` to unsubscribe. If the status changes to `failed`, an Admin can select the rectangle again or restart Core. Both paths reuse cached tiles.

See [Core map data](../../core/docs/maps.md) for the wire format, zoom coverage and offline behavior.
