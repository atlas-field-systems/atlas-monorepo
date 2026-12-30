# Atlas Protocol

Atlas Protocol defines shared records for Gateways, Assets, Tasks, Observations, Tracks, Objects, Plugins, Plugin Jobs and Geo Features. Include records an edge Asset may exchange. Runs, operating areas, users, sessions, events and Core’s computed Observation regions stay outside Protocol.

The [Protocol design](../core/docs/build.md#protocol-review) defines these records once. The [Atlas API](../core/docs/api.md) and [Fieldlink SDK](../gateway/docs/fieldlinks.md#fieldlink-sdk) reuse them. Core owns requests, replies and the shared picture. Each [Fieldlink](../gateway/docs/fieldlinks.md) chooses how to carry the data on its link.

## Build and review

Run `npm ci` and `npm test` in `protocol/`. The tests build the package, type-check a consumer and check the records below. Each file in [schemas](schemas/) defines one type. Folder names group related types and filenames identify them across the package. For example, [Position.json](schemas/position/Position.json) defines `Position`. Run `npm run build` to assemble them into `dist/protocol.json` and regenerate the package. The package needs no running Atlas services.

The schema is a Draft 2020-12 library. Reference a named definition such as `#/$defs/Position` using the schema’s `$id`. Load the exported `@atlas-field-systems/protocol/protocol.json` locally. Enable date-time format checks. When compiling the JSON with Ajv, import `addProtocolKeywords` from `@atlas-field-systems/protocol/ajv` and call `addProtocolKeywords(ajv)` before adding the schema. This registers `closedRing`, which compares the endpoints of every polygon ring. Other schema engines need an equivalent check. The generated validators already include it. The root holds definitions only.

Each definition generates a TypeScript type and a matching validator. The validator accepts unknown input and exposes the last failure in `.errors`.

```ts
import { isCommand, type Position } from "@atlas-field-systems/protocol";

function destination(input: unknown): Position | undefined {
  if (isCommand(input) && input.command === "move-to") return input.position;
}
```

| Passing record | Rejected record | Reason for rejection |
| --- | --- | --- |
| [Commands](examples/commands.json) | [Incomplete destination](invalid/command.json) | Missing longitude |
| [Observations](examples/observations.json) | [Asset symbol on a sighting](invalid/observation.json) | SIDC belongs to the Asset |
| [Asset running update](examples/asset.json) | [Failed Task](invalid/task-update.json) | Missing reason |
| [Asset queue](examples/asset.json) | [Duplicate Task](invalid/queue.json) | T1 appears twice |

Use `GatewayAdmin` for the full example and `Gateway` for the operational view. Core chooses the view, checks permissions, compares requests with registered capabilities and limits, and applies state transitions. Protocol validates individual records. GeoJSON checks cover coordinate order constraints, ranges and array sizes. Each ring must end at its first coordinate, including holes. Polygon topology is unchecked.

Free text must be valid Unicode. Tab, newline and carriage return are the only allowed control characters. Failed Tasks and Plugin Jobs require a reason with at least one non-whitespace character.

Task updates and confirmed queues remain provisional through Core testing. Tracks have no schema or validator yet.

## Review the draft

Show every planned field in each example, including optional fields. Show mutually exclusive forms separately. Keep the examples and schema together when changing a record.

| Example | What to look for |
| --- | --- |
| [Gateway](examples/gateway.json) | Admin view of G1, its registered Assets, IP Fieldlink, diagnostics and editable settings. The measurements and settings are illustrative. |
| [Asset](examples/asset.json) | Scout-2 supports every capability. It is airborne, so takeoff is absent from availability. |
| [Task](examples/task.json) and [Commands](examples/commands.json) | Look up T1 from the queue for its action. The Task state confirms it is running. |
| [Observations](examples/observations.json) and [locations](examples/locations.json) | Two sightings in thread A7.12 show how velocity and confidence change. Each sighting uses one of five location forms. |
| [Plugin](examples/plugin.json) | P3 declares the Plugin Job types it accepts, their targets and options. |
| [Plugin Job](examples/plugin-job.json) | J1 asks P3 to search an area. Core shares the result count and serves the working results on demand. |
| [Geo Feature](examples/geo-feature.json) | A point, line and polygon on the shared map. |
| [Object](examples/object.json) | Metadata for an uploaded file. |
| [Track](examples/track.json) | Placeholder only. All fields are provisional. |

## Shared components

Each component shows a reusable piece of JSON. Each example includes its values in full. When changing a component, update its uses in the same pass.

| Component | Where it fits |
| --- | --- |
| [Identity](components/identity.json) | A record uses `id` for itself and `name` when named. References use the role, such as `assetId`, `pluginId` or `sourceId`. |
| [Contact](components/contact.json) | Assets, Gateways and Plugins share `contact.status`. Core also tracks `lastContactAt` for direct connections. |
| [Position](components/position.json) | The Asset Position report, move destination, sensor origin and point locations all use the same coordinates. Heading belongs to the report. |
| [Geometry](components/geometry.json) | Geo Features, area locations and geographic Plugin Job targets use GeoJSON. |
| [Uncertainty](components/uncertainty.json) | Each [location form](examples/locations.json) groups its errors under `uncertainty`. Bearing and elevation errors use degrees. Distance and coordinate errors use meters. |
| [Orientation](components/orientation.json) | A camera reports bearing and elevation independently of Asset heading. |
| [Velocity](components/velocity.json) | Each sighting can give its own velocity and speed error. |
| [Classification](components/classification.json) | Both forms allow affiliation. Only an Asset description carries a SIDC. An Observation gives its kind. |
| [Attribution](components/attribution.json) | Tasks, Plugin Jobs, Geo Features and Objects record who created them and when. For Objects, creation is upload. |
| [Execution](components/execution.json) | Tasks and Plugin Jobs share state, event time, reason and cancellation request. Only Tasks have a queued state. |
| [Diagnostic](components/diagnostic.json) | A Fieldlink describes each measured value and its unit. |
| [Setting](components/setting.json) | Gateway and Fieldlink configuration includes the value and whether a change requires a restart. |

### Following a Position

In [Asset A7](examples/asset.json), `description.reports` lists supported report names. The separate `reports` array holds current measurements. Observations live in their own threads.

Compare the Position report with [Task T1](examples/task.json). The first gives the current position. The Task’s `action` contains a complete [move-to Command](examples/commands.json) whose `position` gives the destination.

## Asset description

At registration the Asset declares its type, supported [Commands](#commands), [Reports](#reports) and [Settings](#settings), and its operating limits. Its optional [classification](#symbology-and-classification) can include `affiliation` and a 20-digit `sidc`. These stay fixed for the Run, including across reconnects. The Gateway passes the declaration through to Core.

The supported types are `quadcopter`, `fixed-wing`, `rover` and `sensor`. [Integrate each new type explicitly](../core/docs/build.md#changing-asset-support). Any supported type can combine any of the capabilities in this catalogue. For example, two rovers can both report Position while only one reports Battery.

Each Command, Report or Setting is a capability. Define its inputs or values, units, behavior and applicable limits here when a real Asset needs it. The Asset implements the behavior, including any device-specific adaptation.

Core refuses a registration containing an unknown type, Command, Report, Setting or limit and names the unknown entry in the reply.

### Operating limits

An Asset can declare `maxAltitude`, its ceiling in meters above sea level (EGM96). Core accepts a requested altitude at or below that ceiling for `move-to` and `takeoff`. It refuses a higher altitude before changing any work. If the operator omits altitude, the [Command](#commands) keeps its usual behavior.

Every limit has one name, unit and set of Commands in this catalogue. An Asset with no limits declares an empty set.

### Command availability

The Asset also lists which supported Commands it would accept now. It sends this list at registration, when it changes and on reconnect, never on a timer. This is a hint for the Interface. Core checks support and limits independently of availability, even when the Asset is offline.

## Units and coordinates

- Use WGS-84 decimal degrees. A Position uses named latitude and longitude fields. GeoJSON shapes use `[longitude, latitude]` pairs. An area uses a GeoJSON `Polygon` (RFC 7946).
- Distances are in meters.
- Altitudes and terrain heights are in meters above sea level (EGM96). Fieldlinks and Plugins convert other height references before forwarding. Keep altitude and altitude error separate from the horizontal GeoJSON shape.
- Headings and bearings run clockwise from true north in degrees. Use 0 for north and values below 360°.
- Timestamps use **RFC 3339 / ISO 8601** UTC strings to the millisecond (for example, `2026-12-25T02:00:00.123Z`). Radio Fieldlinks may encode timestamps more compactly on the link while preserving millisecond UTC precision.

## Commands

| Command | Inputs and behavior |
| --- | --- |
| `move-to` | Move to a geographic point. Altitude is optional. Omit it to keep the current altitude. |
| `takeoff` | Take off with an optional altitude. Omit it to use the Asset's default takeoff altitude. |
| `return-home` | Return home without inputs. The Asset decides what to do on arrival. |
| `land` | Land without inputs. |

## Settings

`pause` is on or off. While paused, the Asset holds position (or loiters for fixed-wing), suspends its current Task, keeps its queue and starts nothing new. Pausing does not cancel queued Tasks. The Asset reports the value it applied. A request alone does not confirm a change.

## Reports

The Asset sets its reporting rate and timestamps each Report at measurement. The newest measurement of each kind replaces the previous one in full, subject to [Core's clock rule for Positions](../core/docs/api.md#reports). For Observations, keep the newest sighting per thread. Omit unknown values. Zero is a measurement. The Gateway reports [contact](../core/docs/api.md#contact) separately.

| Report | Meaning |
| --- | --- |
| `position` | Latitude and longitude (required) with optional altitude and heading in the [standard units](#units-and-coordinates). |
| `battery` | Charge remaining as a percentage (`0` to `100`). |
| `setting` | The Setting the Asset applied and its value. Declaring a Setting includes this Report. |
| `camera` | Bearing from true north, independent of Asset heading. Elevation in degrees from the horizon, negative down. Report horizontal and vertical fields of view in degrees. Both can reach or exceed 180°. |
| `observation` | [What a source detected](#observation), when and where. |

## Symbology and classification

The Interface uses MIL-STD-2525D/E map symbols.

- Assets and Observations can supply `affiliation`. Its values are `friendly`, `hostile`, `neutral`, `unknown` or `suspect`.
- Only the Asset description can supply `sidc`, a 20-digit Symbol Identification Code.

With neither field supplied, the Interface draws a friendly Asset symbol based on type. For Observations it uses the reported kind and defaults missing affiliation to unknown. These display defaults leave the reported data unchanged.

## Observation

Each Observation identifies its source (Asset or Plugin), thread, observed time, kind, sensor and location. It can include a free-text note. Use the time the source observed it. A late ADS-B packet keeps the time the plane sent it.

- Kinds are `person`, `vehicle`, `vessel`, `aircraft`, `animal` and `other`. Adding a shared kind changes the API.
- Sensors are `camera`, `thermal`, `radar`, `rf`, `acoustic`, `lidar`, `human` and `other`.
- A source may report [affiliation](#symbology-and-classification), motion and confidence for this sighting. These fields do not create a Track.
  - `velocity` gives east and north components, optionally up, in meters per second (ENU). The optional speed error uses the same units.
  - `confidence` describes detection confidence from 0 to 1 inclusive.
- Add structured details with the first Plugin that needs them. Give values Core or fusion must understand a named API field. Details only people read, such as the call sign UAL123, go in a labelled list without an API change.

Fusion decides how much weight to give each sighting. Operators configure how the Interface displays older sightings.

Each source groups sightings of the same thing into a thread. Even a one-off sighting has a thread. The source numbers its own threads, including offline, and starts fresh each Run. See [thread IDs](../core/docs/api.md#ids). Core will combine sightings from different sources into [Tracks](../core/docs/core.md#tracks).

Each location includes a margin of error in meters for distances and degrees for bearings and elevations. Relative forms (`bearing`, `bearing-range` and `range`) carry the sensor's measurement origin (latitude, longitude and optional EGM96 altitude) so Core can compute regions and terrain sight lines accurately for moving Assets and Plugins.

| Form | Location |
| --- | --- |
| `point` | A WGS-84 spot with `latitudeError` (± meters north/south) and `longitudeError` (± meters east/west) |
| `bearing` | Sensor origin, bearing with margin, optional elevation with margin and the sensor's maximum range |
| `bearing-range` | Sensor origin, bearing with margin and distance with margin |
| `range` | Sensor origin and distance with margin |
| `area` | A **GeoJSON (RFC 7946)** `Polygon` with a `boundaryError` in meters |

A `bearing` can include `elevation` from −90° to 90° relative to the horizon, negative down. Supply it together with `uncertainty.elevationError`, the margin in degrees. If the sensor only knows the bearing, omit both. With elevation, maximum range is the distance along the line of sight.

`point` and `area` allow an optional EGM96 altitude and `altitudeError` (± meters). Core adds the [Observation region](../core/docs/core.md#observation-region), one outline showing where the detection could be. Without a height range it lies on the ground. With a lowest and highest altitude it occupies that block of air.

## Objects

Every file stored in Atlas is an Object. An Object has two parts.

- **Content** is the file itself, such as `battery.csv`. Its bytes stay unchanged.
- **Metadata** is the [JSON describing that file](examples/object.json). It carries the Object ID, name, creator, upload time and optional note. Objects have no location.

Operators and Admins can create Objects by uploading files through the Interface. Core credits the uploader and shares metadata in the live picture. Clients use the Object ID to fetch content through the [API](../core/docs/api.md#files) when needed.

## Tracks

The [placeholder Track](examples/track.json) illustrates Core's current location estimate, its time and references to the sightings behind it. Each reference includes the source, thread and observed time. The [fusion rules](../core/docs/core.md#tracks) remain open.

## Tasks and queues

A [Command](examples/commands.json) describes an action and its inputs. A [Task](examples/task.json) assigns that Command to one Asset and tracks its state. A Task update identifies the Task and reports a state change. Completion updates the Task. The Asset works out the steps and owns execution. Atlas has no multi-step plans.

- The Asset reports a Task ID, event time and state (`running`, `done`, `failed` or `cancelled`). A reason is required for failure and optional otherwise.
- The Asset reports its confirmed queue as ordered Task IDs with the time that order took effect.
- The wanted queue gives the requested order. A reorder lists every Task in that queue. In both queues the running Task comes first, then waiting Tasks in order.
- Core marks a new Task `pending`. When the Asset includes a pending Task in its confirmed queue, Core marks it `queued`.
- If the Asset first receives a Task and its cancellation together, it skips execution and reports cancellation. Once work may have reached the Fieldlink, only the Asset can confirm its outcome.

See [Core's Task rules](../core/docs/core.md#tasks) for requests, replacement, cancellation at each handoff and late reports.
