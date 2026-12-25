# Build

The [Atlas overview](systems.md) describes the whole system. Give the building agent the complete plan for the current rehearsal.

## Rehearsals

1. **Atlas Protocol.** Build `protocol/` as a standalone package of **JSON Schema (Draft 2020-12)** definitions, generated TypeScript types and validators, and valid/invalid conformance fixtures. Keep all Core, API and Gateway runtime logic out of `protocol/`. Review and pin it as a `v0.x` contract before building Core. During a Core rehearsal, agents treat `protocol/` as read-only: if Core exposes a schema flaw, stop and record a failing example for owner review between rehearsals. Mark Asset Task outcome and queue report shapes provisional until Core exercises cancellation and late-report races. Freeze to `v1.0` after Core and the first Fieldlink exercise every schema end to end.
2. **Core.** Build the full Core plan below against the pinned `protocol/` package. Use the [shared client](../../packages/atlas-client/README.md) in Node to stand in for connected programs. Exercise the real API, including registration, live updates, Tasks, permissions and history. The build and its checks must run without Gateway, Interface or Simulator source. After review, keep the earned API schemas and black-box tests as the starting point for future Core rehearsals even if Core itself is rebuilt.
3. **Core and Gateway.** Repeat the Core checks. Add the real Gateway, both IP Fieldlink ends and the software rover. Verify discovery, movement, offline work and reconnection through the shared client. A clean Gateway restart must let the same Asset receive queued work.

Stop after each rehearsal. Review the results and any new design decisions with the owner before expanding scope. The [first visible Atlas milestone](systems.md#a-rovers-first-run) follows when the Interface is in scope.

## Stack

- Core uses TypeScript on Node. The shared TypeScript client library runs in browsers and Node. Keep it in [packages/atlas-client](../../packages/atlas-client/README.md).
- Define Protocol and API messages once in **JSON Schema (Draft 2020-12)**. Protocol schemas live in `protocol/` and cover Asset descriptions, Commands, Reports, Settings, Observations and Asset Task/queue reports. Core's API schemas compose them by `$ref` for envelopes, live records, history and Run logs. Generate TypeScript checks for Core and the client. Other languages can use the same schemas. Core owns the rules for computing state.
- Exact message shapes live only in the JSON Schemas. Keep the [API](api.md) and [Protocol](../../protocol/README.md) in plain words. A ticket that adds a message gets its shape approved in review.
- Check JSON WebSocket messages and HTTPS replies against the API schemas, including [Run history](core.md#history) and job results. Core checks each change against its log schema before writing it. Clients receive the resulting records through the [Atlas API](api.md#shared-state).
- Build Gateway views from explicitly shared fields across the whole operation. Include every Gateway's Assets and Tasks. Omit operator identities and administrative information from snapshots, updates and replies.
- Each [Run log](core.md#run-log) is one append-only file in Core's data folder, named by its start time, with one entry per line (JSON Lines).
- Accounts, API keys and ID counters live in SQLite.
- Gateways, Plugins and the Interface connect over HTTPS plus one secure WebSocket.
  - The WebSocket carries connect (kind, API version, ID, name), registration, reports, requests, replies, the heartbeat and the picture stream.
  - HTTPS carries login, the live-connection ticket, file upload and download, [Run history](core.md#history), job working results, tiles and terrain.

## Publishing

- The Atlas client library and the CLIs are public packages on npm.
- Core and Interface images are public images on GitHub's container registry.
- The Core CLI is the npm package `@atlas-field-systems/core-cli`, run as `atlas-core`. Core's image is `ghcr.io/atlas-field-systems/atlas-core`.

## Specs and tickets

Specs and tickets are GitHub Issues in this repository. Each ticket is a sub-issue of its spec. The docs stay the design record. Issues hold the build work.

Write each ticket around behavior the current rehearsal can demonstrate. For example, a client submits a move. A test client in the Gateway role sends the Asset's queue and completion reports. A late client checks the outcome and history.

## First slice

1. Start Core locally in an [open Run](api.md#run) with version checks enabled. No CLI or login is needed.
2. Connect a test client in the Gateway role. Register a rover that declares the Position Report and send a Position.
3. Connect a test client in the Interface role and verify the initial picture includes that Position. Send a second Position, then check both clients receive the change and Core recorded it.

## Order after the first slice

1. Reports, event times, live state and on-demand history in the active Run
2. Heartbeats, Gateway health, reconnects and per-Asset catch-up
3. Tasks, queues and cancellation at each handoff
4. Accounts, roles, session tracking, Gateway management and activity
5. Observations and regions with terrain lookup
6. Geo features, file details and file transfers
7. Plugins and jobs with local installation
8. Map tiles, the operating area and its offline download
9. Local CLI setup, Docker, certificates, Admin recovery, startup, logs and manual updates

## Changing Asset support

- For a known type using existing capabilities, exercise its combination through registration, Core and the Interface. A type never determines support.
- For a new type, add it explicitly to the [Atlas Protocol](../../protocol/README.md), API checks and Interface. Reuse the existing controls and views.
- For a new Command, Report or Setting, define its meaning and limits in the Protocol. Check Core validation, API schemas, the shared client and dedicated Interface behavior. The Gateway normally needs no changes. Check whether the [Fieldlink](../../gateway/docs/fieldlinks.md) needs new encoding.
- Apply the [version rule](api.md#version-check) to API message changes. Check all affected clients together.

## Map data adapters

Core gets map tiles and terrain through adapters. Each service has its own folder, such as `openfreemap/` and `mapterhorn/`. An adapter fetches and downloads from its service and converts what it gets into the standard form Core stores and serves (see [Map data](api.md#map-data)). Anything specific to one service, such as download limits, stays in its adapter. A new provider, or a new kind of map data later, means a new adapter.

- **OpenFreeMap**: downloads an area in batches of at most 3,000 tiles, one after another, with no Admin step between them. OpenFreeMap has agreed to Core caching its tiles and downloading areas this way.
- **Mapterhorn**: uses Mapterhorn at full detail. Where Mapterhorn has no regional source, its heights are Copernicus GLO-30, measured from EGM2008, and the adapter converts them to EGM96 with NGA's published geoid grids. Where a regional source exists (Mapterhorn lists each source's area), the heights come from a national survey whose sea-level reference Mapterhorn doesn't record, so they pass through unchanged, usually within a meter or two of EGM96. One test compares a sample of flat, open spots with NASADEM, which uses EGM96, to catch heights that are far off.

## Testing

Run Core tests in parallel against real Core instances. Test clients use real connections. Test Core's decisions separately from the client's connection handling and record updates. Control time except when checking real contact timeout behavior.

Run the checks below as each participant enters scope. Keep the Node checks independently runnable. Check browser support separately. During the Gateway rehearsal, connect a Gateway from another network in a normal authenticated Run. Use a local open Run only for tests on the same host.

| Exercise | Expected result |
| --- | --- |
| Receive a Position older than the current one | The client reports the late measurement to an open trail. Its current Position remains identical to a fresh snapshot. |
| Send Camera Reports with fields of view of 180° and 190° on each axis | Core accepts both Reports. The live picture and history preserve the reported angles. |
| Register two rovers with different Reports and Settings | Each shows only its own capabilities. Core refuses pause for the rover without it. |
| Remove a supported Command from availability, disconnect the Asset and submit that Command | Core accepts a valid Task. On reconnect, availability refreshes and support and limits stay fixed. |
| Register with `maximumAltitude`, then retry with `maxAltitude` on the same connection | Core names the unknown limit and creates no Asset on the first attempt. Only the corrected registration appears in the picture. |
| Register with an unknown Asset type, Command, Report or Setting | Core names the unknown entry and creates no Asset. |
| Send Observations with optional MIL-STD-2525D/E `affiliation`/`sidc`, ENU `velocity`, `confidence` and `staleAt`, and another with only `kind` | Core accepts and preserves both. An invalid `sidc` or out-of-range `confidence` is refused. |
| Send an `area` Observation as a GeoJSON `Polygon` and a `bearing` Observation with a sensor origin | Core validates both and computes their Observation regions consistently. |
| Declare an 80 m ceiling and try both `move-to` and `takeoff` | Core accepts 80 m and refuses 81 m. An omitted altitude stays omitted. |
| Submit a Command with invalid inputs or outside the declared limits | Core gives a reason and leaves both queues unchanged. |
| Send a valid move, then an over-limit move with **Do it now**. Fetch work history from a new client. | Both Commands appear in order. The refusal time matches the Run log and the reason matches Core's reply. Only the first move created a Task. |
| Refuse a **Do it now** replacement for an unsupported Command | Existing Tasks and both queues stay unchanged. No cancellation reaches the Gateway. |
| Accept a replacement with work already at the Asset | One update includes the pending replacement and cancellation requests. Only the Asset confirms the outcome of work already handed off. |
| Deliver done before an earlier running report and queue | History shows both states in event order. The Task stays done and absent from both live queues. |
| Restart an installed Plugin in a local open Run | It reconnects on loopback with the same ID, jobs and thread numbering. A second installation with the same name has its own ID. |
| Try Asset control with a new Plugin, then grant and remove permission | Core allows control only while granted. Observations still work throughout. In an open Run the grant expires at Run end. |
| Install twice with a blank Admin password | Each installation shows a different password once. Neither password appears in logs. |
| Confirm a queue containing two pending Tasks | Both Tasks and the queue change together. The browser and Gateway see the same result as a fresh connection. |
| Connect a rover using a native device format | The Gateway registers it without an Atlas version. A mismatched Gateway API version still blocks the Gateway. |
| Run a Plugin job with no Assets present | The Plugin sees its job through the same client as the browser. The browser can fetch and display the results. |
| Open the browser after a software rover has moved | The latest Position appears immediately. Requesting its trail returns earlier Positions. The map stays live during inspection. |
| Connect two Gateways and send one Task | Both see the Task without the operator's identity. Only the registering Gateway delivers it. Test cancellation on each side of both handoffs. |
| Reconnect a Gateway with pending reports | The newest measurements arrive first. Older reports fill the correct timeline. Catch-up clears independently for each Asset. |
| Disconnect one of two Interfaces | The disconnected browser queues nothing. The other still works. Reconnecting restores current data and links to missed activity. |
| Compare an Observer, Operator and Admin | All can inspect shared data. Only authorized actions succeed. Only an Admin can configure a connected Gateway. |
| Stop Core and start again | No old Tasks, reports or late deliveries enter the new Run. Inspect the closed Run's log and files locally. Setup and cached maps survive. |

When rehearsing the Interface, exercise operator behavior through the actual browser. Compare [timestamped logs](systems.md#logs) across components when debugging.
