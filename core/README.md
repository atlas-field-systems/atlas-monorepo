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

## Install and recover Core

[Build the CLI and image, set up a local Core, export trust, recover Admin access and enable startup](docs/installation.md).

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

## Resume a Run

Start Core again with the same data directory. The active Run is the single timestamp-named JSON Lines file at the top level. Its filename preserves the original start and Run ID. SQLite continues the Gateway, Asset, Task, geo feature and Object counters.

If a write stopped partway through the final JSON object, Core replays the complete entries, saves the unfinished bytes beside the log as `<run>.incomplete-<uuid>` and trims only those bytes. The `incompleteEntrySaved` record in `diagnostics.log` identifies the file and byte offset. A complete entry missing only its newline stays in the log. Corrupt complete entries still stop startup.

- Core validates retained entries, rebuilds registrations and history, and appends a new `Started` decision to the same log. Shutdown disconnects and the next start show the maintenance gap. Each start leaves all Gateways and Assets out of contact. Heartbeats are live only, so the restored Gateway contact time comes from its last logged connection.
- Core uses the same event ordering for restored work and HTTPS history. It restores the picture without issuing requests. Reconnect with the Gateway key in normal mode or saved Gateway ID in open mode to recover the last contact verdict, queued work and outstanding cancellations. Send missing Positions with their original times. Interfaces receive fresh history tokens.
- [API version 1](../packages/atlas-api/api.json) adds only a Run entry, `Dispatched`. It records Core as source and actor, the owner Gateway ID, Task ID and decision time immediately before the first update or snapshot that sends unfinished work to its owner. From then on Core cannot guarantee the Task stayed local, even if the write is interrupted. A dispatch does not establish Fieldlink handoff. The Gateway’s separate `HandedOff` report blocks Gateway cancellation confirmation across restarts.
- [Restart checks](test/work.test.js) compare the running rover, all 24 delayed-report orders and a pre-creation completion with retained history. The [registration check](test/registration.test.js) verifies continued IDs.

## Inspect and end a Run

**Ending a Run cannot stop physical motion.** Inspect the work, request cancellation separately if needed and check for confirmed outcomes. An Admin can also end with work outstanding.

- [API version 1](../packages/atlas-api/api.json) adds `InspectRunRequest` and the accepted `RunInspected` reply. Its `RunInspection` includes the Run ID, warning and all unfinished attributed Tasks, including displaced work. Each outstanding cancellation has `execution.cancelRequested` set and carries its requester and time. Only an Admin can inspect or send `EndRunRequest`. The request names the Run to end and gets the usual accepted or refused reply.
- Local callers use `core.inspectRun()` and `await core.endRun(run)`. Only the local call supports `await core.endRun(run, { stop: true })` for maintenance. This leaves Core stopped until the next startup. Ordinary `core.close()` preserves the active Run.
- Core writes a final `Ended` decision with the Interface session or `local` actor, time and stop choice. It moves the timestamped log and entire `uploads/` directory together under `archives/<run>/`. Archives stay local until manually deleted. The [Run checks](test/run.test.js) compare a real HTTPS upload with its archived bytes.
- Core retires history tokens and closes live connections. By default it immediately serves a new Run on the same port with an empty picture, history and uploads. SQLite counters and setup outside the Run stay in place. The [shared client](../packages/atlas-client/README.md#inspect-and-end-a-run) supplies the prior Run on open Gateway retries and uses the key in normal Runs.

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

A fresh registration always starts empty, including when a rover returns to a previous Gateway. A same-Run Gateway restart restores the registrations in its snapshot.

## Confirm queues and execution

The [API schema](../packages/atlas-api/api.json) stays at version 1. The [work tests](test/work.test.js) and [sandboxed browser](test/browser/consumer.test.js) exercise the [client calls](../packages/atlas-client/README.md#follow-confirmed-work).

- An open Run Interface sends a `ReorderRequest` with every wanted ID exactly once. The running Task stays first. Core records `Reordered` with the device and decision time. Only the wanted order changes.
- Only the registering Gateway sends `QueueRequest` and `TaskRequest` for Tasks assigned to the Asset. They carry Protocol's ConfirmedQueue and TaskUpdate respectively. Core writes `QueueReceived` or `TaskReceived` with the Asset source, Gateway actor, raw report and receipt time. Report IDs stay in diagnostics. All three requests use the existing accepted and refused replies.
- Queue membership advances only pending Tasks. Core publishes the Asset and all changed Tasks in one update. Running pins the head of both orders. A new execution report replaces the reason. Final outcomes remove work from both orders and leave the Task available for inspection.
- `WorkHistory.decisions` includes the original pending Task, reorders and raw reports in event order. The live order can differ from the raw order while keeping the queue's effective time. `AssetState.tasks` supplies each Task at the selected instant, omitted when empty. Both HTTPS routes limit creator and reorder requester IDs to live Interface authorization.

Protocol's queue and execution records cover these reports directly. The API carries the source, receipt time and authorization separately.

## Cancel and replace work

[API version 1](../packages/atlas-api/api.json) uses the same accepted and refused replies. The [work checks](test/work.test.js) use independent TLS clients on both sides of each handoff. The [browser check](test/browser/consumer.test.js) replaces two queued Tasks in a single update.

- Core records the first [dispatch](#resume-a-run) to the owning Gateway. A disconnect leaves that evidence intact. Other Gateways receive operational copies only.
- An open Run Interface sends a `CancelRequest`. Core appends `CancelRequested` with requester, decision time and target. For work never sent to the owner, the target records Core confirmation immediately. Finished work stays visible and leaves delivery.
- Only the registering Gateway can report `handoff` or attest with `confirmUnsent` that it dropped work before Fieldlink handoff. Core records `HandedOff` and `ConfirmedUnsent` with Gateway ID and receipt time. A recorded handoff, queue membership or execution prevents Gateway confirmation. The Gateway is responsible for knowing what it handed off. The Asset reports its actual outcome through the existing Task update.
- With `doItNow` set to true, Core validates the Command before selecting every unfinished Task for the Asset, including those outside both queues. One `TaskRequested` entry holds the pending replacement and cancellation targets. Its creator and time apply to all targets. One update contains the Asset and affected Tasks. A refusal records the attempt and changes no work.
- Protocol's closed Task has only `execution.cancelRequested` for cancellation. It cannot carry the requester, request time or confirmer. The API uses Protocol components in `AttributedTask` and `OperationalTask`, adding cancellation details. The flag clears on outcome. Confirmation records Core, Gateway ID or Asset ID and the decision, receipt or Asset event time respectively. Gateway views omit creator and requester on both transports.

[Client examples](../packages/atlas-client/README.md#cancel-and-replace-work) show how to inspect outstanding cancellations and distinguish delivery from visibility.

## Reconcile delayed work

The [work checks](test/work.test.js) compare live watches, new clients and HTTPS state across all 24 arrival orders of two starts, the second completion and an empty queue. The [browser check](test/browser/consumer.test.js) also receives an earlier start after completion.

- Core rebuilds one Asset’s work from accepted requests and handoff decisions, then applies its reports in event order. The same calculation supplies historical state using only events through the selected instant. A Task first appears at creation, even if its reported outcome predates creation. A later cancellation request retains its attribution when an earlier outcome arrives.
- The first accepted final outcome stands. A displaced Task keeps its last execution until its own outcome arrives. Only the Asset’s current `running` record pins a queue head. Before any queue report, the first start supplies the effective time. Once reports exist, the latest queue’s effective time survives changes to the displayed order.
- The Run log retains acceptance order. `WorkHistory.decisions` sorts by original event, decision or receipt time with acceptance order breaking ties. Raw reports keep their times, reasons, orders and receipt times, including reports that leave the picture unchanged.
- Protocol’s closed Asset and Task records have no field for stale work. [API version 1](../packages/atlas-api/api.json) uses `AssetRecord` in snapshots, updates and HTTPS state. It references Protocol Asset fields and adds optional `staleWork`. On loss of Asset or Gateway contact, `queues: true` covers both orders and `taskIds` lists all unfinished Tasks, including displaced work. Returning contact removes the marker. Registration and Run entry shapes stay unchanged.

## Sign in and govern devices

For a normal Run pass `mode: "normal"` to `startCore`. The first normal start also requires `initialAdmin: { username, password }` from trusted local setup. Supply it once. SQLite stores lowercase usernames, roles and independently salted scrypt hashes. Repeating startup cannot reset or recreate an account. Local Admin recovery belongs to the CLI.

Core listens on loopback by default. A normal Run can listen on the network with `listenOnNetwork: true`. Omitting the mode starts an open Run for local tests. Each new `Started` entry records the mode and Core refuses a different mode until Run end. Earlier logs without a mode are open. Open Interfaces retain device attribution and Run administration. Only signed-in users can change accounts. Normal Runs require each Gateway to supply its own key.

[API version 1](../packages/atlas-api/api.json) adds the following [client flow](../packages/atlas-client/README.md#sign-in-to-a-normal-run).

- HTTPS and WebSocket accept the Core origin and the exact HTTPS origin configured as `localInterface`. Normal Runs also accept `https://atlasinterface.com`. Node clients can omit Origin. Authentication applies independently.
- HTTPS `POST /login` takes `Login` and returns `SignedIn`. Use its bearer token for all history, `POST /ticket` and `POST /logout` (204). Missing or invalid authorization returns 401. Each login has its own untimed in-memory session and public device ID.
- `LiveTicket` authorizes one `TicketConnect` before 30 seconds elapse. The snapshot gives the mode and `InterfaceSession` with device ID, name, role and signed-in username. A network retry obtains another ticket. Close code 4001 stops retries. Restart and Run end discard all sessions and tickets.
- Operators and Admins request `devices` for a `Devices` reply with each Interface's identity, contact and last contact. Admins can send `disconnectDevice` with its ID. The `Disconnected` entry credits the Admin. Logout and disconnect revoke only that session.
- All signed-in users can inspect operational data and history. Operators and Admins also manage work. Only Admins inspect or end the Run. Core checks each request in arrival order. Task creators, cancellation and reorder requesters and normal Interface Command refusals carry the username. The log keeps actor credit after deletion. Account changes and credentials stay out of logs.
- Account requests use the existing accepted and refused replies. Every change ends the affected user's sessions. Devices and accounts are outside Atlas Protocol. No Protocol change is needed.

The [access tests](test/access.test.js) register a rover through an authenticated Gateway for normal work tests. The [browser checks](test/browser/consumer.test.js) include reload and outage recovery across two trusted HTTPS origins.

## Control Gateway access

The [API schema](../packages/atlas-api/api.json) remains at version 1 until release. See the [client example](../packages/atlas-client/README.md#use-a-gateway-key) and [sandboxed browser checks](test/browser/consumer.test.js).

- Only a signed-in Admin can send a `KeyRequest`. `createKey` takes a nonblank label and kind (`gateway` or `plugin`). Only the issuing reply, `KeyCreated`, carries the secret alongside `KeyMetadata`. `listKeys` returns a `KeyList` with each active key’s public ID, kind, label and UTC creation time. `revokeKey` takes that ID and returns the ordinary accepted or refused reply.
- Core generates 32 random bytes per key and returns them as unpadded base64url. SQLite retains the SHA-256 digest, metadata and last Run and program ID. A normal Gateway uses `KeyConnect` over WSS and the key as a bearer credential for HTTPS history. It cannot request an Interface ticket. Open Runs skip key management and use `GatewayConnect`.
- Core chooses the registration by key within the active Run, even after restart or a name change. A second connection waits while the first is live. The next Run gives the key a fresh registration. Revoking removes the key, closes its socket with 4001 and credits the Admin in the disconnect entry. Existing work stays visible. New Tasks, including replacements, are refused for those Assets even after restart. A new key requires fresh registrations.
- Both modes share the same operational fields across Gateways. Snapshots, updates and historical state select Gateway contact and health, Asset declarations, reports, Settings, queues and Task execution. Work history includes decisions, raw reports and handoffs. Only the registering Gateway can report or deliver. Gateway responses exclude operator and device identities, key metadata and administrative records.
- Protocol’s Task requires creator attribution. `OperationalTask` reuses Protocol IDs, Command and Execution and keeps creation and cancellation times without creator or requester. `AssetRecord` reuses Protocol queue fields. `GatewayRecord` uses operational components while health and Fieldlink details are still unknown on connection. See [online management](#manage-online-gateways) for the full view.

The [contact matrix](test/loss.test.js) interrupts each direction in both modes and checks identities, watches and waiting work after recovery. The [access checks](test/access.test.js) compare live, late-joining, historical and restarted views. Test captures redact credentials before retaining frames.

## Review activity and service status

[API 1](../packages/atlas-api/api.json) adds Interface activity and service inspection. The [client example](../packages/atlas-client/README.md#review-an-outage) shows how to retrieve a missed interval.

- Each Interface snapshot and update carries `activityCount`, the number of eligible entries Core has accepted this Run. A connection, refusal or handoff can advance the count with empty record lists. Gateway frames omit the count and skip these empty updates.
- HTTPS `GET /runs/{run}/activity` returns `Activity` with the active Run and chronological events. Optional integer counts `after` and `through` select entries after the first count up to and including the second, defaulting to zero and the current count. Core selects in acceptance order before sorting by event time. A delayed Task report belongs to the interval when it arrived and appears at its original time. Ties retain acceptance order.
- `ActivityEvent` selects validated Run entries for starts, connections, registrations, health and contact changes, availability, catch-up, work, refusals and requested or applied Settings. Credit comes from the recorded actor, including former users. Internal dispatch records and routine measurements stay out of the feed. The log rebuilds the same count after restart.
- Every Interface role can read activity and request `service` over WSS. Normal HTTPS uses the login session and open HTTPS uses the live Interface history token. Gateways cannot read either result. The existing `devices` request gives Operators and Admins individual contact and last contact.
- `ServiceReply.status` counts Interfaces, Gateways and Assets with contact yes. `uptimeMs` starts at Core startup and `runDurationMs` at the original Run start. `load` is the fraction of time the Node event loop was active over the last five seconds. `usedBytes` and `totalBytes` describe the filesystem holding Core data. Health reports `ok` while serving requests with space available or `storageFull` when no blocks are available to Core.

Activity and service status belong to the API. No Protocol change was needed. See the [ordering and clock checks](test/activity.test.js) and [two-device browser exercise](test/browser/consumer.test.js).

## Manage online Gateways

[API 1](../packages/atlas-api/api.json) uses the [Protocol Gateway example](../protocol/examples/gateway.json) for confirmed configuration. See the [client calls](../packages/atlas-client/README.md#manage-an-online-gateway) and [TLS checks](test/management.test.js).

- A Gateway sends `GatewayDetailsRequest` about itself. Core logs `GatewayDetailsReceived` and replaces health, active Fieldlink, diagnostics and both settings groups together. Core owns identity, membership and contact. Both Protocol views require health and a Fieldlink, so `GatewayRecord` permits a partial `ConnectingGateway` until that first report. Afterwards Admins receive Protocol `GatewayAdmin`. Other Interfaces and all Gateways receive Protocol `Gateway`, including diagnostic descriptions, values and optional units.
- Only Admins can send `ManageGatewayRequest`. An edit names a reported setting in the chosen group and matches its current value type. Restart targets the Gateway or its Fieldlink. Core refuses disconnected targets and assigns a fresh UUID to each attempt. The accepted `ManagementAccepted` reply returns that ID. Only the target receives a `Management` frame with the ID and action. The caller's request ID and identity stay with Core.
- Only that Gateway can send `ManagementResultRequest` for the outstanding ID. Successful edits require the confirmed value. All other metadata stays intact, including `requiresRestart: false`. A successful restart carries no value. A failure carries a reason.
- A Gateway restart stays `relayed` across disconnect. Core accepts one result from the same Gateway in the same Run and never resends the request. Disconnect closes edits and Fieldlink restarts as `unknown`. A Core restart or Run end closes all outstanding actions as `unknown`.
- The log and Admin HTTPS activity include each `ManagementEvent` with the original requester, target, action, time, source and outcome. Core records relay or refusal, then the Gateway's result or Core's interruption decision. Operators and Observers receive `ManagementSummary` with attribution, times, operation, target and status. Setting names, values and failure details stay private. Gateways have no activity access.
- Core restores confirmed Run records for inspection. The Gateway owns persistence and applies edits and restarts locally. It advertises only remotely editable, nonsecret settings. Fieldlink selection, Core address, trust and keys stay local. Protocol defines the two picture views. Management messages and audit events belong to the API.

## Follow Observation threads

[API version 1](../packages/atlas-api/api.json) accepts a Protocol Observation in a Gateway's `ReportRequest`. The Asset must declare observation support, belong to that Gateway and match the measurement's source. New registration returns `lastThread: 0`. The owner can send `ResumeAssetRequest` with the existing Asset ID to get the same registration reply and the highest thread number seen in this Run. This leaves support and work intact.

- Each `Observed` Run entry credits the Asset and Gateway and saves the original measurement, receipt time and computed region. Replay reads that region directly. Diagnostic report IDs stay in the separate diagnostic log.
- A `Sighting` shares just the measurement, region and receipt time. `Records.observations` carries the newest sighting by observed time for each source and thread. Sightings older than the current one travel as `LateReport` with the Asset ID. Observation traffic stays separate from the Asset's current reports and the activity feed.
- HTTPS `GET /runs/{run}/observations/{sourceId}/{thread}` returns `SightingHistory` for the active Run, including the latest sighting, in observed order. A repeated source, thread and observed time replaces that sighting in history and the picture if current. The log retains each acceptance. Unknown threads return 404.

Core uses WGS-84 geodesics for point bounds and radial measurements. Arcs sample at most one degree apart. Inner distances stop at zero. Bearings initially extend to maximum range. For areas, Core checks polygon topology, projects locally in metres around the first vertex, expands the boundary and fills newly enclosed gaps. Existing holes shrink with the margin and remain until they collapse. The original polygon stays in the measurement. Height is ground unless a point or area supplies both altitude and altitude error, including zero. The interval gives minimum and maximum EGM96 metres.

The [Observation checks](test/observations.test.js) exercise all five regions and both transports. Protocol checks ring closure but deliberately leaves topology unchecked. A closed bow tie passes that structural check and Core refuses it. Protocol also allows altitude without an error. Core uses the ground rule in that case.

### Terrain refinements

Pass an optional async `heightAt({ latitude, longitude })` to `startCore`. It returns ground height in EGM96 metres for a WGS-84 point. Core has no bundled terrain provider. Without a lookup, or if any required sample is unavailable (`undefined` or rejection), the entire original wedge stays in place.

Core first shares the full bearing. For camera, thermal, lidar, radar and human sightings, it traces the same rays from the reported altitude or local ground. It samples the origin, each 10 metres and the range endpoint, filling in between samples. Without elevation each ray stops at the first rise above the sensor altitude. With elevation the [outline](docs/core.md#observation-region) spans the visible ground within the angle, its margin and line-of-sight range. If no ray sees ground, the full wedge stays.

Only a changed outline adds a `Refined` Run entry. Core is both source and actor. The entry identifies the sighting by `sourceId`, `thread` and `observedAt` and stores the new `region` and `decidedAt`. The original measurement and receipt time stay intact. Core shares the complete sighting through the current or late channel and uses the saved region for history and restart. Replacing the same sighting or ending the Run discards outstanding results for it.

## Shared map features

[API 1](../packages/atlas-api/api.json) accepts `createFeature`, `replaceFeature` and `deleteFeature` from Operators, Admins and Plugins. Each accepted reply returns `featureId`. Core allocates M IDs from a persistent counter. Replacement and deletion require a live feature in this Run.

- Create and replace take a complete `FeatureInput`. Core checks the Protocol label, colour, geometry and optional note. The Protocol schema accepts whitespace-only text, zero-length lines and closed self-crossing rings. Core requires a nonblank label and checks line and polygon validity with JSTS.
- The latest accepted replacement wins. Omitting a note removes it. Core supplies the [Geo Feature](../protocol/examples/geo-feature.json) ID and attribution, preserving the creator and creation time through all edits. Core credits the Plugin ID, open Interface ID or signed-in username.
- `Records.features` contains the latest records. Deletion replaces the drawing with its ID, original attribution and `deletedAt`. The Run log and Interface activity contain `featureCreated`, `featureReplaced` and `featureDeleted` events with the resulting record, acting Interface or Plugin and Core decision time. Replay restores the same records and history. The next Run starts empty.
- HTTPS `GET /runs/{run}/features/{featureId}` returns `FeatureHistory` in acceptance order, including deletion. An unknown feature or closed Run returns 404. Protocol requires the creator on a Geo Feature, so the API defines a Gateway view. Snapshots, updates and history expose creation time as `createdAt` and omit creator and actor identities. Gateways cannot edit or read Interface activity.

See the [TLS checks](test/features.test.js) and [shared client](../packages/atlas-client/README.md#shared-map-features).

## Files

[API 1](../packages/atlas-api/api.json) shares [Object metadata](../protocol/examples/object.json) in `Records.objects` on arrival and in updates. Bytes travel separately over HTTPS. The persistent SQLite F counter supplies the storage name. The supplied filename is display text.

- The live snapshot gives each connection a private `uploadToken`. Use it as the bearer credential for file uploads, Job result replacements and provider changes. Core resolves the live session again when the body arrives. Closing the connection or ending the Run retires the token. Exercise captures redact it.
- Send multipart form data with a JSON string in `metadata` and binary file in `content`. The `Upload` JSON carries `requestId`, `name` and optional `note`. Only a Gateway supplies `assetId`, required for one of its own registrations. Operators, Admins and Plugins upload as themselves. Core returns `UploadReply` with the matching request ID and either an accepted `objectId` or a refusal reason.
- Any role can read the original bytes with `GET /runs/{run}/objects/{objectId}` using the same access as history. The response is an octet-stream attachment. Unknown or deleted Objects and closed Runs return 404. Transfers currently buffer the file in memory.
- Operators, Admins and Plugins use WSS `replaceFileNote` or `deleteFile` with a request ID and Object ID. Omit `note` to clear it. The last accepted note wins. Each success returns `objectId`. Deletion leaves the ID, original attribution and `deletedAt` in the picture. Restart restores these records. Run end retains all original files, including deleted ones, in `archives/{run}/uploads/`.
- Run entries and Interface activity include `fileUploaded`, `fileNoteReplaced` and `fileDeleted`, with the resulting record, actor, source and decision time. Attribution keeps the upload time and username, open Interface ID or Plugin ID. For an Asset upload, the Asset is creator and source, and its Gateway is the actor.
- Protocol requires attribution on Object metadata. The API's `OperationalObject` gives Gateways the creation time and, for Asset uploads, the Asset ID from the original upload event. This keeps Interface identities private even when a device ID resembles an Asset ID.

See the [TLS checks](test/files.test.js) and [shared client](../packages/atlas-client/README.md#files).

## Plugin registration and Asset control

[API 1](../packages/atlas-api/api.json) registers a Plugin during WSS identification. A normal Run uses `KeyConnect` with a Plugin key. An open Run uses `PluginConnect` with a stable local `installationId`. Core stores the installation digest and Run binding in SQLite. Neither credential appears in shared records, activity or the Run log.

- Each registration gets a persistent P number. The snapshot returns a `PluginSession` with ID and display name, plus `lastThread` at the snapshot root. A busy identity waits for its existing connection to disconnect. The same Run restores the ID and highest thread after restart. A new Run gives the client a fresh ID and returns `lastThread` zero.
- All roles receive Protocol [Plugin](../protocol/examples/plugin.json) records in `Records.plugins`, including contact and declared `pluginJobTypes`. Service counts include connected Plugins.
- A Plugin sends `observe` with a request ID, diagnostic report ID and Protocol Observation. Core checks the source against the session. The same region, refinement and history rules apply as for Assets. A late Plugin sighting carries `pluginId`. Core credits Tasks, file uploads and drawings to the P ID and records the actor on each edit. A live Plugin uses its private `historyToken` for attributed HTTPS history and downloads. Activity remains Interface-only.
- An Admin sends `setPluginControl` with a request ID, registered `pluginId` and boolean `mayCommandAssets`. Core records the Admin, decision time and new value in a `pluginControl` event. Admins receive all `Records.pluginControls` and each Plugin receives its own. Gateways receive operational records without grants or requester identities.
- Control starts off. Core checks each command, replacement, reorder, cancellation and pause change. A normal grant follows the key across Runs until withdrawn or the key is deleted. Open grants replay from the current Run log and expire at Run end. Feeds and edits work throughout. A grant confers no Admin rights.

See the [Plugin checks](test/plugins.test.js), [contact tests](test/loss.test.js) and [client example](../packages/atlas-client/README.md#connect-a-plugin).

## Plugin Jobs

[API 1](../packages/atlas-api/api.json) accepts optional `pluginJobTypes` only on Plugin identification, by key or local installation. Omission declares a background feed with no Job types. Each registration supplies the current list for new requests. The `connected` entry preserves it for restart. Existing Jobs keep their original input.

- Operators, Admins and other Plugins send `startJob` with `requestId`, `pluginId`, `jobType`, `target` and `options`. Asset control is independent. Core checks registration and revocation, then validates the declared type, target and every option before allocating a persistent J ID. Defaults initialize the caller's form. Submit the complete set, including empty text and zero.
- Area and point use Protocol GeoJSON. Core checks polygon validity. Record targets must identify a current Asset, Observation thread or undeleted geo feature. No Asset is needed for geographic analysis.
- A successful request returns `jobId`. The Job starts pending. The assigned Plugin alone sends `reportJob` with `requestId`, `jobId`, `state`, `eventTime` and optional `reason`. A one-time Job can report done after running or cancelled even while pending. An ongoing Job cannot report done and can report cancelled only after a stop request. Either can report failed at any time with a nonblank reason. Outcomes are final. Jobs can run concurrently and stay in creation order.
- The same callers who can start work can send `cancelJob` with `requestId` and `jobId`. This requests a stop for ongoing work. The execution state and time stay unchanged. The request remains visible until the Plugin reports an outcome.
- `Records.jobs` includes finished work. Core sends contact changes together with the affected unfinished Jobs. They show `stale` while disconnected, including newly accepted pending work. Admin Run inspection includes `unfinishedJobs` when the Run has Jobs. Restart restores pending work, execution and cancellation. Ending a Run clears Jobs and retains the J counter.
- Run entries and Interface HTTPS activity carry the resulting [Protocol Job](../protocol/examples/plugin-job.json). Core records `jobStarted` and `jobCancelRequested` with actor and decision time. `jobReported` includes Plugin source, actor, receipt time and the reported event time. Gateways see operational updates and snapshots with creation time only. Plugins and Interfaces see the creator. Only Interfaces can fetch activity.

Protocol requires attribution and has no stale flag on a Job. The API references its fields for both live views. Protocol also accepts repeated type or option names and choice defaults outside the list. Core rejects those ambiguous declarations and blank identifiers.

See the [connection checks](test/plugins.test.js), [sandboxed browser](test/browser/consumer.test.js) and [client usage](../packages/atlas-client/README.md#plugin-jobs).

### Job results

- An assigned Plugin can include `answer` in a WSS `reportJob`. The latest supplied answer stays on the Job when later reports omit it. The initial `resultCount` is zero.
- The assigned Plugin posts JSON with `requestId` and `results` to `/runs/{run}/jobs/{jobId}/results` over HTTPS using its live upload token. Core validates the whole list and its geometry before accepting it. The reply carries the request ID and either the accepted Job ID or a refusal reason. Each accepted list replaces the previous one, including an empty list or an update after completion.
- Every role can GET that HTTPS path using the same credentials as history. Core returns the active Run, Job ID and ordered results. The client checks both IDs and the result shapes. Live Job updates carry the count and answer. Gateway views omit creator identity.
- Protocol GeoFeature requires an ID and attribution. A working result has neither. Protocol defines it as `WorkingResult`. Saving it as a shared feature requires a nonblank label. An Operator or Admin sends WSS `saveJobResult` with `requestId`, `jobId` and the selected `result`. Core checks the whole value against the current list so a replacement cannot change which drawing gets saved. It creates a new M ID and credits the saver through the usual `featureCreated` event.
- Each `jobResultsReplaced` Run entry includes the Plugin source and actor, receipt time, updated Job and complete list. Interface activity omits the list. Restart restores the last set. Replacing it leaves shared Observations and saved features alone. Ending the Run archives the entries and clears the live results.

## Manage local Plugin installations

After [setup](docs/installation.md), use `atlas-core` or the equivalent `node core/dist/cli/index.js` from the repository root with local Docker access. It opens no operator session. The [Docker exercise](test/docker/install.test.js) provisions an isolated example.

Set `ATLAS_HOME` (default `~/.atlas`) to the CLI directory. Keep it outside Core's data folder. For a separately provisioned container, a minimal `core.json` describes the existing container, user-defined Docker network, Run mode, internal HTTPS port and absolute path to the public CA file.

```json
{"container":"atlas-core","network":"atlas","mode":"normal","port":8443,"ca":"/opt/atlas/ca.pem"}
```

In normal mode, start the container's server with `startCore({mode: "normal", listenOnNetwork: true, ...})` to listen on its IPv4 interfaces. The certificate must cover the container name. By default Core binds to loopback. In open mode it always binds to loopback, even with that option set.

```sh
node core/dist/cli/index.js plugin install IMAGE --key-file PATH
node core/dist/cli/index.js plugin list --json
node core/dist/cli/index.js plugin edit ID
node core/dist/cli/index.js plugin enable ID
node core/dist/cli/index.js start
node core/dist/cli/index.js plugin stop ID
node core/dist/cli/index.js plugin update ID
node core/dist/cli/index.js plugin start ID
node core/dist/cli/index.js plugin disable ID
node core/dist/cli/index.js plugin remove ID
node core/dist/cli/index.js stop
```

- Install pulls the image and prompts for every setting. Press Enter for the displayed value. Use the returned installation UUID for local commands. Names can repeat. Each normal installation needs its own Plugin key. Supply it from a private file on install or replace it on edit. Omit the key for an open Run.
- New installations are disabled. Enable starts one if Core is running. Core start launches enabled installations and skips incompatible ones with a warning. Stop preserves enablement. Disable stops the container until enabled again. Remove stops it and forgets its settings and identity. It leaves the image available to other installations.
- Edit and update take effect on the next Plugin start. Update pulls the saved image reference again, keeps compatible settings by name, prompts for incompatible values and takes defaults for new settings. Starts use the saved image ID and recheck its API label without pulling.
- The CLI saves settings and keys in owner-only `plugins.json`. Docker administrators can inspect container environments. The CLI never prints keys. Keep credentials out of ordinary settings.

Every command accepts `--json`. Prompts go to stderr. Supply one answer per line on stdin. Successful Plugin commands return `{id, image, imageId, api, enabled, running, settings}`, with `warning` for version mismatches and `removed: true` on removal. List returns an array. Core start and stop return `{running, plugins}` for Core and enabled installations. Running describes Docker state. Check contact through the Atlas client. Errors exit nonzero with `{error}` on stderr.

### Plugin image contract

Use label `org.atlas.api` for the integer Atlas API version (currently `1`). Label `org.atlas.settings` contains a JSON array of [Protocol Plugin options](../protocol/examples/plugin.json) with unique names, including a text setting named `name`.

```json
[
  {"name":"name","label":"Display name","kind":"text","default":"Search"},
  {"name":"limit","label":"Maximum","kind":"number","default":5},
  {"name":"shape","label":"Shape","kind":"choice","choices":["point","outline"],"default":"point"}
]
```

The [example worker](test/docker/worker.js) uses the shared client. Read the HTTPS URL from `ATLAS_CORE`, the read-only CA path from `ATLAS_CA` (also `NODE_EXTRA_CA_CERTS`) and the JSON settings object from `ATLAS_SETTINGS`. Normal containers use Docker DNS and receive `ATLAS_API_KEY` as the client's `key`. Open containers share Core's network stack, reach 127.0.0.1 and receive `ATLAS_INSTALLATION_ID` as `installationId`. Core assigns the Run's Plugin ID.

Run `npm run test:docker` separately on Linux with OpenSSL, tar, Docker's containerd image store and a local `node:26-slim` image. Use `DOCKER_SUDO=1 npm run test:docker` for passwordless sudo Docker access. The test serves a temporary loopback registry, pulls real images and exercises TLS in both modes on a private Docker network. It restarts one of two same-name workers and checks its running and pending Jobs and next Observation thread.

## Maps and offline areas

An Admin can prepare one rectangle for offline use. Everyone sees its outline and progress. Core also fetches tiles on demand and retains the area and cache across Runs. [Map data](docs/maps.md) covers provider setup, HTTPS resources, height conversion and the live NASADEM comparison. The [controlled TLS tests](test/maps.test.js) run with `npm test` without provider access.
