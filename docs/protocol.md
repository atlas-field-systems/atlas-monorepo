# Atlas Protocol

Core exchanges messages with Gateways, Plugins, and the Interface. All Asset messages pass through a [Gateway](gateway.md).

## Shared state

Every Interface and Gateway gets a complete operational snapshot on connection and reconnection. Core streams subsequent changes in the order it accepts them. The shared package applies those changes locally. The same visibility rules apply to the snapshot, changes and replies. Exclude operator identities and administrative data from Gateway views.

- [Core](core.md#shared-picture) owns current state. Earlier events, file contents, detailed job results, map tiles and terrain are available on request.
- A request for [history](core.md#history) names data in the active Run. Core can reconstruct state at a selected time. The Interface can also request earlier entries from the shared activity feed.
- Every Gateway sees the same operational Tasks. Only the Gateway that registered an Asset delivers its work and supplies its reports.
- The Asset examples below describe the messages clients need to understand. Device behavior, peer discovery and Asset requests or subscriptions for wider Atlas data remain provisional.

## Registration

In a normal Run, an Interface supplies its single-use connection ticket and configured device name. Core tracks that connection separately from other devices for the account. In an open Run the Interface itself identifies the origin of each action.

A Gateway authenticates with its key in a normal Run. It reports its name, active Fieldlink, health, diagnostics and settings descriptions separately from its heartbeat. For [remote management](gateway.md#remote-management), Core relays an authorized request to the online Gateway and receives its result and confirmed settings.

The Gateway registers each Asset with the description and current Command availability the Asset supplies.

- `description`: what the Asset is (see Asset description).
- `availableCommands`: the Commands it accepts now.

## Names

Every Asset, Gateway and Plugin sends a `name` when it registers, such as "Scout-2". Its own config sets it. Core only displays it and never uses it as an ID.

## Asset description

What an Asset is. Part of Registration.

- Type: quadcopter, fixed-wing, rover or sensor.
- Reports it sends: any of position, battery, setting, observation, camera.
- Settings it has: `pause`.
- Commands it supports: any of the Commands.

## Commands

The work Core can send an Asset:

- move-to: a point (latitude, longitude) and an optional altitude. Left out, the Asset keeps its current altitude.
- takeoff: an optional altitude.
- return-home: nothing. The Asset knows its own home.
- land: nothing.

Core refuses a Command that the Asset's description does not list.

## Reports

An Asset reports its position, battery, camera, and settings. The Gateway relays [contact](#contact) separately.

- Each report carries the time it was measured, set by the Asset. Core keeps the newest by that time, not the last to arrive.
- Each report replaces the last report of its own kind completely. An unknown value is left out, never sent as 0, and a value left out means unknown.
- The Asset sets its reporting rate. The Fieldlink handles delivery. Core records and streams each accepted report, retaining both measurement and receipt times. Each report has an ID solely for [diagnostic logs](systems.md#logs).
- During catch-up, send current reports first. Each Gateway indicates which Assets still have earlier reports outstanding. Core fills gaps in the original Run using event time. Closed Runs cannot receive reports.
- Every time in the Protocol is UTC, to the millisecond.

## Position

Where an Asset is: latitude, longitude, altitude, heading.

- Latitude and longitude in degrees.
- Every altitude in the Protocol is in meters above sea level (EGM96). Assets and Plugins convert before sending reports. Core and the Interface use reported altitudes as received. The [Task editor](interface.md#sending-work) converts operator input from height above ground before sending a Command.
- Heading in degrees from true north.

## Battery

How much charge an Asset has left, as a percentage.

## Contact

The Gateway reports whether its Fieldlink has contact with each Asset (`yes` or `no`). Contact starts as unknown. While the Gateway is out of contact, all its Assets show no. Core keeps the last reported value for use on reconnect.

Core sends a heartbeat every second to each Gateway, Plugin and Interface. Each Gateway and Plugin sends one back every second. Heartbeats need no reply and stay out of the Run log. After five seconds without a heartbeat from a Gateway or Plugin, Core closes that connection and records the loss of contact.

## Camera

Where an Asset's camera points:

- Bearing in degrees from true north, not from the Asset's heading.
- Elevation in degrees from the horizon. Negative is down.
- Horizontal and vertical field of view in degrees.

## Setting

Turns `pause` on or off for an Asset. While paused, the Asset holds its position, suspends its current Task, keeps its queue and starts nothing new.

Core refuses a pause request for an Asset whose description does not list `pause`.

## Observation

Something a sensor detected: what it is, which source saw it, its thread, and where.

What it is: person, vehicle, vessel, aircraft, animal or other, plus an optional free-text note. Adding a kind is a Protocol change.

Sensor: camera, thermal, radar, rf, acoustic, lidar, human or other.

Structured details, such as an ADS-B call sign, are added with the first Plugin that needs them. A value Core or fusion must understand gets a named Protocol field. A value only people read goes in a labelled list, such as "Call sign: UAL123", which needs no Protocol change.

"Where" is one of 5 forms, each with a margin of error:

- point: an exact spot
- bearing: a direction from the point it was measured from, plus the sensor's maximum range
- bearing-range: a direction plus a distance, from the point it was measured from
- range: a distance only, from the point it was measured from
- area: a region

Point and area take an optional altitude and vertical margin. Margins are in meters for distances and degrees for bearings.

Each Observation carries the time it was observed, set by the source. Core uses that time, not the time the Observation arrived. Example: an ADS-B packet that reaches Core 10 seconds late keeps the time the plane sent it.

## Observation region

Core works out where the detected thing could be, from the Observation's form and margin of error. This is Core's own result, not a drawing aid for the interface. Core puts the region in the Observation record, so no other program works it out and replaying a Run log needs no terrain.

Shape: an outline on the map, plus an optional height range (lowest and highest altitude).

- No height range: the thing is on the ground.
- With a height range: the thing is somewhere in that block of air. Example: an aircraft from ADS-B data.

Outlines by form:

- point: a circle with the margin as radius
- bearing: a wedge, the bearing plus or minus its margin, out to the sensor's maximum range
- bearing-range: the bearing plus or minus its margin, at the distance plus or minus its margin
- range: a ring at the distance, plus or minus the margin
- area: the area, grown by the margin. A region is always one outline, so if growing closes a gap, the enclosed space is filled in.

A point or area with an altitude gets a height range of that altitude plus or minus its vertical margin. Without an altitude, it is on the ground.

For camera, thermal, lidar, radar and human sensors, a bearing's wedge stops where it meets terrain, because they can't see through it. Core traces rays across the wedge, at most 1° apart, at the sensor's altitude when measured (ground height there if not given). Along each ray, Core checks the ground height every 10 meters, fills in between checks, and stops the ray where the ground first rises above that altitude. A fully blocked bearing has zero range. Ground heights and sight lines use the same terrain calculation. For rf, acoustic and other sensors the wedge does not stop.

## Command availability

Which Commands an Asset would accept right now. Registration gives the starting list. This message updates it.

Sent only at registration, when it changes and on reconnect. Never on a timer.

It is a live hint for the Interface. Core never refuses a Task because of it.

## Task

One Command for one Asset. Core accepts Tasks for out-of-contact Assets. A Task starts pending and has no timeout within the Run. It becomes queued when it appears in the queue the Asset reports. See [Task states](core.md#tasks) for who confirms each outcome.

Atlas has no multi-step plans. The Asset works out the steps of a Task itself. A Command can carry complex work later, such as surveying an area, still as one Task.

## Task state report

The Asset reports what happened to a Task: running, done, failed or cancelled. A reason is required for failed and optional otherwise.

## Cancel

Use the [handoff rule](core.md#cancellation). Core or the registering Gateway can confirm cancellation only when it knows it never forwarded the Task. After handoff to the Fieldlink, only the Asset can confirm the outcome. If a new Task and its cancellation arrive together, skip execution and report cancellation. Until confirmation, show **Cancel requested**. For a Plugin job, wait for the Plugin's report.

## Task queue

A reorder lists every Task in the wanted queue, with the running Task first. Core keeps the last confirmed order visible and shows awaiting Asset while the queues differ.

The Asset reports its whole queue through the Gateway, with the running Task first and waiting Tasks in order. Core shares each updated wanted queue in full. Only the registering Gateway relays it, applying the cancellation rule first.

## Geo features

Points, lines and areas on the shared map. Each holds its shape, a label, an optional note and a colour: red, orange, yellow, green, blue or purple. Core stores the colour.

Operators, Admins and Plugins add, edit and delete them. An edit replaces the whole geo feature, and the last edit wins. Core records each change. A deletion leaves a record in the picture and the Run log.

## Files

Core shares the name, time, optional location and note for each upload. A client requests the file itself from Core when needed. Anyone who can edit geo features can edit a file's location and note, with the last edit winning, and can delete any file. Each edit replaces the location and note together: a field left out is cleared. The file itself never changes. A deletion leaves a record in the picture and the Run log.

## Map data

- Terrain heights: the height of the ground at any spot. Used by the interface, Plugins and Core (for Observation regions). Atlas assumes terrain data is available.
- Operating area: an admin prepares one offline map area and watches its tiles and terrain download. It downloads tiles and terrain at the provider's full detail. The Admin selects the area once, as a rectangle, and Core downloads all of it. Everyone sees its outline and download progress in the picture. Progress moves in whole percent, so selecting an area adds one change plus at most 100 progress changes to the Run log. If a download fails, it stops and the area shows failed until an Admin selects an area again or Core restarts. A new operating area replaces the old outline. Tiles already cached stay.
- Providers: the tile provider and the terrain provider are Admin settings. Atlas bundles no provider. It starts with OpenFreeMap for tiles and Mapterhorn for terrain, which allow Core to cache their data and need no key. A provider setting may include a key. Only Core uses the key; the Interface shows Admins only whether one is set.
- Core serves tiles and terrain to Interfaces, Gateways and Plugins on demand. Regardless of provider, Core returns map tiles as vector tiles and terrain as Terrarium image tiles with heights in meters above sea level (EGM96). Each provider has an adapter in Core that converts its data to this form (see [Map data adapters](build.md#map-data-adapters)).
- The map shows the credit each provider's licence requires.
- Core serves cached tiles. With internet, it also fetches missing tiles and caches them. The operating area is what is guaranteed to work offline.
- If Core stops before the operating area finishes downloading, it fetches only the missing tiles and terrain when it starts again.

## Jobs

Messages for Plugin jobs. How jobs behave is in [plugins.md](plugins.md).

- Plugin registration: a Plugin declares the job types it takes.
- Job: one job for one Plugin.
- Job state report: the Plugin reports running, done, failed or cancelled, with an optional short text answer.
- Job results: working results attached to a job, in the same shapes as geo features.

## Run

A Run lasts from when Core starts to when it stops. Each Run starts with fresh registrations, Tasks, reports and shared state. [Setup and cached maps persist](core.md#between-runs). Data from closed Runs stays in local archives.

An open Run is for testing: no login, no API keys, and every person using the Interface is an Admin. Gateways and Plugins keep their usual limits. It is a start option in the Core CLI, and the Interface shows a banner while a Run is open. Each connection states what it is: Gateway, Plugin or Interface. In a normal Run, people sign in and programs use keys. Open Runs are for local testing: never start one on a Core reachable from the internet.

## Version check

Install and update each program independently. Only an exact match with Core's Protocol version can connect. A mismatch names both versions and tells the operator which component needs updating.

The Protocol version is one whole number in the shared schemas, raised once in each release that changes any message. It stays the same while that release is being built. Programs compare that number, not package versions. When Core refuses a connection over a mismatch, it sends its own Protocol version. That reply accepts any version number, so a program on another version can still read it. A Gateway refuses an Asset on a different Protocol version the same way and names both versions.

## Refusals

Each request carries an ID the sender picks. Core replies with that ID in one of two ways: accepted, with the new record's ID (such as T5) or the data asked for (such as a new API key), or refused, with a reason. There are no other reply kinds.

A refused request leaves the connection open, so the program can fix it and resend. Only a Protocol version mismatch closes the connection.

## IDs

Core issues short IDs: a letter for the kind of thing plus a number, such as G1 (Gateway), A1 (Asset) or T1 (Task). Plugins use P, jobs J, files F and geo features M. Short IDs save bytes on the radio.

Find an Observation by its thread and observed time. A diagnostic report ID has no role in this lookup.

A source (Asset or Plugin) numbers its own threads, even while offline. Example: A7.12, P3.1. The registration reply includes the last thread number Core has seen from that source, so after a restart the source carries on from there.

## Text

Free text, such as names, Task reasons and Observation notes, must be valid Unicode with no control characters except tab, newline and carriage return.

## Left out

Core v1 added these. Atlas Core does not have them:

- an event log with resume points
- a Gateway receipt with reconnect tokens
- resume points for the picture stream after an outage
