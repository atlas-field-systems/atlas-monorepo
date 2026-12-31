# Atlas API

Core offers one IP API to Gateways, Interfaces and Plugins through the [shared client](../../packages/atlas-client/README.md). The [Atlas Protocol](../../protocol/README.md) defines Asset capabilities and their meaning. The API lets clients read records, make requests and report outcomes. Core checks who can do each action.

## Shared state

1. On connection or reconnection, Core sends a fresh snapshot of the entire [shared picture](core.md#shared-picture) the client can see.
2. Core records each accepted change and calculates its effects. It sends the affected records in full, together in one update. Updates follow Core's acceptance order. For example, a queue confirmation can change both the queue and several Tasks.
3. The client updates its copy by record identity, such as a Task ID or an Observation thread, before notifying local readers. A panel can read a Task and its queue together. Core sends deletion records for files and geo features.

The same permissions apply to the snapshot, updates and replies. Every Gateway sees all operational Tasks, but only the registering Gateway delivers work and reports for an Asset. Gateway views exclude operator identities and administrative data.

[History](core.md#history), earlier activity, file contents, detailed Plugin Job results, terrain and map tiles are available on demand. Core reconstructs state at a selected time in the active Run.

## Client library

Use the same Atlas client in a browser or on a server. It handles connection and reconnection, checks messages, matches replies to requests and keeps one local picture per connection. It reports connection status and replaces the whole copy on reconnect. A program can watch individual records or follow the whole picture. The whole-picture watch runs once when attached and once after each complete update or replacement snapshot, including a new Run. These watches run locally and leave the complete picture available.

After losing Core, the client marks the picture stale. For requests still awaiting a reply, tell the caller the outcome is unknown. Reject new offline actions. Never replay either on reconnect. [Interfaces](interface.md#losing-the-connection) keep local inspection available. Gateways own [Report catch-up](gateway.md#report-delivery).

For an established Gateway or Plugin, the client retries every second. If Core still sees the previous connection, keep retrying with the same identity while Core checks contact. Never displace a live connection or create a second registration. Stop when the program closes the connection or Core rejects its key.

Core identifies the active Run on every connection, including the first connection after a program restarts. A [Core restart](core.md#restarting-core) preserves the Run, so the client restores the same identity and resumes watches with a fresh picture. When an Admin ends a Run, Core closes the connections. Gateways and Plugins automatically register when the next Run starts and leave the old work behind.

For example, a map watches the rover's Position, a Gateway watches the wanted queues for its Assets and a Plugin watches its Plugin Jobs. Each uses the same client to make requests within its permissions. A reply tells the caller whether Core accepted a request. Only a confirmed update changes the shared picture.

### A late Position

A rover's 10:02 Position reaches Core after its 10:05 Position. Core sends the late report in its update even when no current record changes. The current Position stays at 10:05. The client exposes the report separately from changes to current records, so the map can fill the gap without moving the rover backwards.

Only the Asset knows where home is. When the Asset finishes Return home or switches to another Task, Core sets `routeOriginSince` on its record. Use a Position measured at or after that time to start the next route. Earlier Positions still belong on the map and trail. Core revises the cutoff as late reports arrive.

## Asset data

Core's API schemas reference the [Protocol definitions](../../protocol/README.md#units-and-coordinates) directly. Fieldlinks and Plugins convert native altitudes to EGM96 before sending them to Core. Core and the Interface use reported altitudes as received. The [Task editor](interface.md#sending-work) converts height above ground before sending a Command.

## Registration

In a normal Run, an Interface supplies its single-use connection ticket and configured device name. Core tracks that connection separately from other devices for the account. In an open Run the Interface itself identifies the origin of each action.

A Gateway authenticates with its key in a normal Run. It reports its name, active Fieldlink, health, diagnostics and settings descriptions separately from its heartbeat. For [remote management](gateway.md#remote-management), Core relays an authorized request to the online Gateway and receives its result and confirmed settings.

The Gateway registers each Asset with its name and two values supplied by the Asset.

- `description` carries the [Asset description](../../protocol/README.md#asset-description), fixed for the Run.
- `availableCommands` carries the initial [availability hint](../../protocol/README.md#command-availability). The Gateway relays updates separately.

Core checks the Asset type, capabilities and [operating limits](../../protocol/README.md#operating-limits) before assigning an Asset ID.

A [Plugin](plugins.md#identity) registers with an API key in a normal Run or its local installation ID in an open Run. Core returns the same Plugin ID on reconnection within the Run.

## Names

Registration includes a configured `name` for each Asset, Gateway and Plugin, such as "Scout-2". Core only displays it and never uses it as an ID.

## Reports

Core records and streams each accepted [Report](../../protocol/README.md#reports), retaining measurement and receipt times. The newest measurement stays current, except for [Positions more than five seconds ahead of Core](core.md#history). Each Report has an ID solely for [diagnostic logs](systems.md#logs).

Core accepts an Observation without waiting for terrain. A later [region update](core.md#observation-region) belongs to the same sighting, identified by source, thread number and observed time. It never moves a newer sighting out of the live picture.

During [catch-up](gateway.md#report-delivery), send current Reports first. Each Gateway indicates which Assets still have earlier Reports outstanding. Core fills gaps in the original Run using event time. Closed Runs cannot receive Reports.

## Contact

The Gateway reports whether its Fieldlink has contact with each Asset (`yes` or `no`). Contact starts as unknown. While the Gateway is out of contact, all its Assets show no. Core keeps the last reported value for use on reconnect.

Core sends a heartbeat every second to each Gateway, Plugin and Interface, and each one answers it. Heartbeats stay out of the Run log. After five seconds of silence, either side treats the connection as lost. Core closes it and records the loss of contact. The client marks its picture stale and starts [retrying](#client-library).

## Asset requests

Clients request [Tasks and queue changes](../../protocol/README.md#tasks-and-queues), cancellations and [Settings](../../protocol/README.md#settings). Core [checks requests](core.md#asset-requests) before changing the picture. Core shares each updated wanted queue in full. Only the registering Gateway relays the [current running and waiting Tasks](gateway.md#what-flows-each-way), applying the [cancellation rule](core.md#cancellation) first. It preserves the Asset's event times on Task state and queue reports. Core applies the [late report rules](core.md#late-task-reports).

History preserves each Asset queue exactly as reported. The live queue puts the current running Task first and excludes finished Tasks. Its `effectiveAt` refers to the last queue report, even when a Task update changed the displayed order. Before the first queue report, a running Task can establish the head using its event time.

[Do it now](core.md#do-it-now) sends one replacement request for one Asset. On acceptance the reply identifies the new Task. A refusal cancels nothing.

An Asset's [work history](core.md#history) includes accepted and refused Commands. Each refusal carries the time, the Command and the reason from Core's reply. It creates no Task.

## Geo features

[Shared map features](../../protocol/examples/geo-feature.json) use GeoJSON (RFC 7946) points, lines and polygons. Each has a label, an optional note and a colour chosen from red, orange, yellow, green, blue or purple. Core stores the colour.

Operators, Admins and Plugins add, edit and delete them. An edit replaces the whole geo feature, and the last edit wins. Core records each change. A deletion leaves a record in the picture and the Run log.

## Files

Operators and Admins upload files over HTTPS. A Gateway can upload only for its own registered Assets. Core credits the Asset and shows that credit to every Gateway.

Core shares [Object metadata](../../protocol/README.md#objects) for each stored file. A client requests the content by Object ID when needed. Anyone who can edit geo features can edit a file's note, with the last edit winning, and can delete any file. The file itself never changes. Deletion ends download access and leaves a record in the picture and the Run log. The original bytes remain in the local Run archive. See the [file API](../README.md#files).

## Map data

- Terrain heights: the height of the ground at any spot. Used by the interface, Plugins and Core (for Observation regions).
- Operating area: an admin prepares one offline map area and watches its tiles and terrain download. It downloads tiles and terrain at the provider's full detail. The Admin selects the area once, as a rectangle, and Core downloads all of it. Everyone sees its outline and download progress in the picture. Progress moves in whole percent, so selecting an area adds one change plus at most 100 progress changes to the Run log. If a download fails, it stops and the area shows failed until an Admin selects an area again or Core restarts. A new operating area replaces the old outline. Tiles already cached stay.
- Providers: the tile provider and the terrain provider are Admin settings. Atlas bundles no provider. It starts with OpenFreeMap for tiles and Mapterhorn for terrain, which allow Core to cache their data and need no key. A provider setting may include a key. Only Core uses the key. The Interface shows Admins only whether one is set.
- Core serves tiles and terrain to Interfaces, Gateways and Plugins on demand. Regardless of provider, Core returns map tiles as vector tiles and terrain as Terrarium image tiles with heights in meters above sea level (EGM96). Each provider has an adapter in Core that converts its data to this form (see [Map data adapters](build.md#map-data-adapters)).
- The map shows the credit each provider's licence requires.
- Core serves cached tiles. With internet, it also fetches missing tiles and caches them. The operating area is what is guaranteed to work offline.
- If Core stops before the operating area finishes downloading, it fetches only the missing tiles and terrain when it starts again.

## Plugin Jobs

See the [Plugin Job example](../../protocol/examples/plugin-job.json) and [execution rules](plugins.md#plugin-jobs).

- Plugin registration: a Plugin declares the Plugin Job types it takes.
- Each [Plugin Job](plugins.md#plugin-jobs) identifies its Plugin, type, target, options and any cancellation request.
- Plugin Job state report: the Plugin reports running, done, failed or cancelled, with an optional short text answer.
- Plugin Job results: working results attached to a Plugin Job, in the same shapes as geo features.

## Run

Starting Core without an active Run begins a new one. It lasts until an Admin ends it, even if [Core restarts](core.md#restarting-core). [Ending a Run](core.md#between-runs) closes its log. Each Run starts with fresh registrations, Tasks, reports and shared state. [Setup and cached maps persist](core.md#between-runs). Data from closed Runs stays in local archives.

Each connection identifies itself as a Gateway, Plugin or Interface. In a normal Run, people sign in and programs use keys.

Use the Core CLI to start an open Run for local tests on loopback only. Open Runs skip login and API keys. Every Interface has Admin access and shows a banner. Gateways and Plugins keep their usual limits. An Admin must [end the active Run](core.md#between-runs) before switching modes.

## Version check

Each Gateway, Interface and Plugin must match Core's Atlas API version exactly. The shared schemas declare one whole number. Raise it once per release that changes any API message. A library or application release that leaves the API unchanged keeps the same number.

Core returns its version on a mismatch. The client can always read this reply and shows both versions and which component needs updating.

This check stops at the Gateway. An Asset needs no Atlas version or client library. A change to map administration can require new API clients while the same rover continues to use its existing Fieldlink.

## Refusals

Each request carries an ID the sender picks. Core replies with that ID in one of two ways: accepted, with the new record's ID (such as T5) or the data asked for (such as a new API key), or refused, with a reason. There are no other reply kinds.

Core tells the operator what to change in plain words and includes units for measured limits. A refused Command has the same reason in the reply, the Asset's work history and the activity feed. A refused queue reorder or Asset Setting gets only a reply.

A refused request leaves the connection open, so the program can fix it and resend. An API version mismatch closes the connection.

## IDs

Core issues short IDs: a letter for the kind of thing plus a number, such as G1 (Gateway), A1 (Asset) or T1 (Task). Plugins use P, Plugin Jobs J, Objects F and geo features M.

Find an Observation by its thread and observed time. A diagnostic report ID has no role in this lookup.

A [thread](../../protocol/README.md#observation) combines the source ID and its thread number, such as A7.12 or P3.1. The registration reply includes the last thread number Core has seen from that source, so after a restart the source carries on from there.

## Text

Free text, such as names, Task reasons and Observation notes, must be valid Unicode with no control characters except tab, newline and carriage return.
