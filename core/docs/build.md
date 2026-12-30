# Build

The [Atlas overview](systems.md) describes the whole system. The component blueprints record design decisions.

## Planning work

Start with a goal and a check that shows it works. For example, an operator who joins late should see Scout's current Position immediately. Open a second browser after Scout moves, inspect an earlier point on the trail and check that the live Position keeps updating. The [integration tests](../../test/integration/README.md) show which checks already exist.

GitHub specs and sub-issues are optional. For a fresh rehearsal, follow the order below and keep the work on one integration branch.

## Rehearsals

1. **Atlas Protocol.** [Review the JSON examples](#protocol-review) first. Build the standalone package after the owner approves the shapes. Keep Protocol unpinned throughout rehearsals.
2. **Core.** Build the full Core plan below against the current `protocol/` package in the repository. Use the [shared client](../../packages/atlas-client/README.md) in Node to stand in for connected programs. Exercise the real API, including registration, live updates, Tasks, permissions and history. The build and its checks must run without Gateway, Interface or Simulator source.
3. **Core and Gateway.** Repeat the Core checks. Add the real Gateway, both IP Fieldlink ends and the software rover. Verify discovery, movement, offline work and reconnection through the shared client. A clean Gateway restart must let the same Asset receive queued work.

For each fresh build after Protocol review, give the builder the current blueprints and the current Protocol package. Leave out previous implementations, Core API schemas and test suites. Reviewers can run earlier tests separately after the build.

Stop after each rehearsal. Review the results and any new design decisions with the owner before expanding scope. Update the blueprints when the design caused a problem. Leave coding mistakes to the build. The [first visible Atlas milestone](systems.md#a-rovers-first-run) follows when the Interface is in scope.

## Protocol review

Start with [examples of the final JSON](../../protocol/README.md#review-the-draft). During design review, iterate only on these examples. Defer schemas, code generation, validators and tests until the owner requests implementation.

After review, build the standalone package from the approved examples using JSON Schema (Draft 2020-12). Generate TypeScript types and validators and check passing and failing examples.

During the Core rehearsal, capture examples that expose problems in Protocol, including cancellation and late Task or queue reports. Review them with the owner after the rehearsal. Fix confirmed Protocol issues in the schemas, examples and tests together, then rerun the affected checks.

Reserve the first version pin for the first real release at `0.0.1`.

## Stack

- Core uses TypeScript on Node. The shared TypeScript client library runs in browsers and Node. Keep it in [packages/atlas-client](../../packages/atlas-client/README.md).
- Define API messages in JSON Schema (Draft 2020-12). Use `$ref` to reuse Protocol definitions in requests, replies, live records, history and Run logs. Generate TypeScript checks for Core and the client. Core computes shared state.
- Exact message shapes live only in the JSON Schemas. Keep the [API](api.md) and [Protocol](../../protocol/README.md) in plain words. Get each new message shape approved in review.
- Check JSON WebSocket messages and HTTPS replies against the API schemas, including [Run history](core.md#history) and Plugin Job results. Core checks each change against its log schema before writing it. Clients receive the resulting records through the [Atlas API](api.md#shared-state).
- Build Gateway views from explicitly shared fields across the whole operation. Include every Gateway's Assets and Tasks. Omit operator identities and administrative information from snapshots, updates and replies.
- Each [Run log](core.md#run-log) is one append-only file in Core's data folder, named by its start time, with one entry per line (JSON Lines).
- Accounts, API keys and ID counters live in SQLite.
- Gateways, Plugins and the Interface connect over HTTPS plus one secure WebSocket.
  - The WebSocket carries connect (kind, API version, ID, name), registration, reports, requests, replies, the heartbeat and the picture stream.
  - HTTPS carries login, the live-connection ticket, file upload and download, [Run history](core.md#history), Plugin Job working results, tiles and terrain.

## Publishing

- The Atlas client library and the CLIs are public packages on npm.
- Core and Interface images are public images on GitHub's container registry.
- The Core CLI is the npm package `@atlas-field-systems/core-cli`, run as `atlas-core`. Core's image is `ghcr.io/atlas-field-systems/atlas-core`.

## First Core exercise

1. Start Core locally in an [open Run](api.md#run) with version checks enabled. No CLI or login is needed.
2. Connect a test client in the Gateway role. Register a rover that declares the Position Report and send a Position.
3. Connect a test client in the Interface role and verify the initial picture includes that Position. Send a second Position, then check both clients receive the change and Core recorded it.

## Remaining Core work

1. Reports, event times, live state and on-demand history in the active Run
2. Heartbeats, Gateway health, reconnects and per-Asset catch-up
3. Tasks, queues and cancellation at each handoff
4. Core restarts and ending a Run
5. Accounts, roles, session tracking, Gateway management and activity
6. Observations and regions with terrain lookup
7. Geo features, file details and file transfers
8. Plugins and Plugin Jobs with local installation
9. Map tiles, the operating area and its offline download
10. Local CLI setup, Docker, certificates, Admin recovery, startup, logs and manual updates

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
| Register two rovers with different Reports and Settings | Each shows only its own capabilities. Core refuses pause for the rover without it. |
| Remove a supported Command from availability, disconnect the Asset and submit that Command | Core accepts a valid Task. On reconnect, availability refreshes and support and limits stay fixed. |
| Register an Asset with an unknown type, capability or limit | Core names the unknown entry and creates no Asset. |
| Send a sighting with just the required fields, then one with affiliation, velocity and confidence | The live picture and history preserve the supplied fields. |
| Send an area as a GeoJSON polygon and a camera bearing with a sensor origin | Core shares both immediately. A later terrain update refines the same sighting. |
| Submit a Command with invalid inputs or outside the declared limits | Core gives a reason and leaves both queues unchanged. |
| Refuse a **Do it now** replacement for an unsupported Command | Existing Tasks and both queues stay unchanged. No cancellation reaches the Gateway. |
| Accept a replacement with work already at the Asset | One update includes the pending replacement and cancellation requests. Only the Asset confirms the outcome of work already handed off. |
| Deliver done before an earlier running report and queue | History shows both states in event order. The Task stays done and absent from both live queues. |
| Delay T1 completion. Deliver T1 running, T2 running, T2 done and a later empty queue in every order | Live, fresh, restarted and historical views agree on an empty queue and no current Task. T1 has no confirmed outcome until its completion arrives. |
| Receive a completion stamped one millisecond before Task creation | Keep the reported timestamp. History shows the outcome from creation onward and agrees with live state after restart. |
| Restart an installed Plugin in a local open Run | It reconnects on loopback with the same ID, Plugin Jobs and thread numbering. A second installation with the same name has its own ID. |
| Try Asset control with a new Plugin, then grant and remove permission | Core allows control only while granted. Observations still work throughout. In an open Run the grant expires at Run end. |
| Install twice with a blank Admin password | Each installation shows a different password once. Neither password appears in logs. |
| Confirm a queue containing two pending Tasks | Both Tasks and the queue change together. The browser and Gateway see the same result as a fresh connection. |
| Connect a rover using a native device format | The Gateway registers it without an Atlas version. A mismatched Gateway API version still blocks the Gateway. |
| Run a Plugin Job with no Assets present | The Plugin sees its Plugin Job through the same client as the browser. The browser can fetch and display the results. |
| Open the browser after a software rover has moved | The latest Position appears immediately. Requesting its trail returns earlier Positions. The map stays live during inspection. |
| Connect two Gateways and send one Task | Both see the Task without the operator's identity. Only the registering Gateway delivers it. Test cancellation on each side of both handoffs. |
| Interrupt a connection in each Run mode. Let the program notice first, then repeat with Core noticing first. | The client marks the picture stale and reports unanswered requests without replay. Gateway and Plugin recover their identities and watches. The Gateway sees each waiting Task once. |
| Move Scout from North to South, pause it, then return to North | Each switch starts a new registration with empty work. Scout stays still until a fresh move. Restarting North alone preserves the current registration and queue. |
| Lose contact with T1 awaiting an outcome outside both queues | T1 stays on the stale list across cancellation requests and Core restart. Contact clears staleness. A confirmed outcome removes T1 from unfinished work. |
| Reconnect a Gateway with pending reports | The newest measurements arrive first. Older reports fill the correct timeline. Catch-up clears independently for each Asset. |
| Disconnect one of two Interfaces | The disconnected browser queues nothing. The other still works. Reconnecting restores current data and links to missed activity. |
| Compare an Observer, Operator and Admin | All can inspect shared data. Only authorized actions succeed. Only an Admin can configure a connected Gateway. |
| Restart Core while a rover is running a Task | The rover returns with the same ID, Task and trail. Positions measured during the gap fill in. The operator can cancel the Task and the rover confirms it. |
| Stop Core with a Run in progress, then try to update Core or change modes | The CLI refuses both changes. The Run and its work stay intact. |
| Choose End Run and stop, then update Core or change modes | The change succeeds. A fresh Run begins on the next start. |
| Select End Run while a rover is running a Task | The Task is listed. Request cancellation and follow it through confirmation. Ending the Run remains a separate Admin decision. |
| End a Run with reports buffered at both Fieldlink and Gateway | Gateways and Plugins register automatically in the next Run. No old Tasks or reports cross over. The closed log and files remain available locally. Setup and cached maps survive. |

When rehearsing the Interface, exercise operator behavior through the actual browser. Compare [timestamped logs](systems.md#logs) across components when debugging.
