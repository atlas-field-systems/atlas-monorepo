# Atlas Protocol

Atlas Protocol defines what Assets can do and what their data means. An Asset declares its capabilities, receives Commands and reports measurements and outcomes.

The [Protocol package](../core/docs/build.md#protocol-review) defines these records once. The [Atlas API](../core/docs/api.md) and [Fieldlink SDK](../gateway/docs/fieldlinks.md#fieldlink-sdk) reuse them. Core owns requests, replies and the shared picture. Each [Fieldlink](../gateway/docs/fieldlinks.md) chooses how to carry the data on its link.

## Asset description

At registration the Asset declares its type, supported [Commands](#commands), [Reports](#reports) and [Settings](#settings), and its operating limits. It may also declare an optional [MIL-STD-2525D/E](#symbology-and-classification) `affiliation` and 20-digit `sidc`. These stay fixed for the Run, including across reconnects. The Gateway passes the declaration through to Core.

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
- Altitudes and terrain heights are in meters above sea level (EGM96). Fieldlinks and Plugins convert other height references before forwarding. Keep altitude and vertical margin separate from the horizontal GeoJSON shape.
- Headings and bearings run clockwise from true north in degrees. Use 0 for north and values below 360°.
- Timestamps use **RFC 3339 / ISO 8601** UTC strings to the millisecond (for example, `2026-12-25T02:00:00.123Z`). Radio Fieldlinks may encode timestamps more compactly on the link while preserving millisecond UTC precision.

## Commands

| Command | Inputs and behavior |
| --- | --- |
| `move-to` | Move to a geographic point. Altitude is optional. Omit it to keep the current altitude. |
| `takeoff` | Take off with an optional altitude. Omit it to use the Asset's default takeoff altitude. |
| `return-home` | Return to the Asset’s home without inputs. For aircraft, the proposed arrival behavior is landing or, for fixed-wing aircraft, loitering. |
| `land` | Land without inputs. |

## Settings

`pause` is on or off. While paused, the Asset holds position (or loiters for fixed-wing), suspends its current Task, keeps its queue and starts nothing new. Pausing does not cancel queued Tasks. The Asset reports the value it applied. A request alone does not confirm a change.

## Reports

The Asset sets its reporting rate and timestamps each Report at measurement. The newest measurement of each kind replaces the previous one in full. For Observations, keep the newest sighting per thread. Omit unknown values. Zero is a measurement. The Gateway reports [contact](../core/docs/api.md#contact) separately.

| Report | Meaning |
| --- | --- |
| `position` | Latitude and longitude (required) with optional altitude and heading in the [standard units](#units-and-coordinates). |
| `battery` | Charge remaining as a percentage (`0` to `100`). |
| `setting` | The Setting the Asset applied and its value. Declaring a Setting includes this Report. |
| `camera` | Bearing from true north, independent of Asset heading. Elevation in degrees from the horizon, negative down. Report horizontal and vertical fields of view in degrees. Both can reach or exceed 180°. |
| `observation` | [What a source detected](#observation), when and where. |

## Symbology and classification

Assets and Observations can supply two fields for MIL-STD-2525D/E map symbols.

- `affiliation` can be `friendly`, `hostile`, `neutral`, `unknown` or `suspect`.
- `sidc` is a 20-digit Symbol Identification Code.

When both are absent, the Interface draws a friendly symbol for an Asset using its type and an unknown affiliation for an Observation using its kind. These display defaults leave the reported data unchanged.

## Observation

Each Observation identifies its source (Asset or Plugin), thread, observed time, kind, sensor and location. It can include a free-text note. Use the time the source observed it. A late ADS-B packet keeps the time the plane sent it.

- Kinds are `person`, `vehicle`, `vessel`, `aircraft`, `animal` and `other`. Adding a shared kind changes the API.
- Sensors are `camera`, `thermal`, `radar`, `rf`, `acoustic`, `lidar`, `human` and `other`.
- A source may report [classification](#symbology-and-classification), motion and freshness for this sighting. These fields do not create a Track.
  - `velocity` gives east and north components, optionally up, in meters per second (ENU). The optional speed error uses the same units.
  - `confidence` describes detection confidence from 0 to 1 inclusive.
  - `staleAt` gives the UTC time at which this sighting becomes stale. It stays in the live picture until a newer sighting replaces it or the Run ends.
- Add structured details with the first Plugin that needs them. Give values Core or fusion must understand a named API field. Details only people read, such as the call sign UAL123, go in a labelled list without an API change.

Each source groups sightings of the same thing into a thread. Even a one-off sighting has a thread. The source numbers its own threads, including offline, and starts fresh each Run. See [thread IDs](../core/docs/api.md#ids). Core will combine sightings from different sources into [Tracks](../core/docs/core.md#tracks).

Each location includes a margin of error in meters for distances and degrees for bearings. Relative forms (`bearing`, `bearing-range` and `range`) carry the sensor's measurement origin (latitude, longitude and optional EGM96 altitude) so Core can compute regions and terrain sight lines accurately for moving Assets and Plugins.

| Form | Location |
| --- | --- |
| `point` | A WGS-84 spot with horizontal margin |
| `bearing` | Sensor origin, bearing with margin and the sensor's maximum range |
| `bearing-range` | Sensor origin, bearing with margin and distance with margin |
| `range` | Sensor origin and distance with margin |
| `area` | A **GeoJSON (RFC 7946)** `Polygon` with margin |

`point` and `area` allow an optional EGM96 altitude and vertical margin. Core adds the [Observation region](../core/docs/core.md#observation-region), one outline showing where the detection could be. Without a height range it lies on the ground. With a lowest and highest altitude it occupies that block of air.

## Tasks and queues

A Task is one Command for one Asset. The Asset works out the steps and owns execution. Atlas has no multi-step plans.

- The Asset reports a Task ID, event time and state (`running`, `done`, `failed` or `cancelled`). A reason is required for failure and optional otherwise.
- The Asset reports its confirmed queue as ordered Task IDs with the time that order took effect.
- The wanted queue gives the requested order. A reorder lists every Task in that queue. In both queues the running Task comes first, then waiting Tasks in order.
- Core marks a new Task `pending`. When the Asset includes a pending Task in its confirmed queue, Core marks it `queued`.
- If the Asset first receives a Task and its cancellation together, it skips execution and reports cancellation. Once work may have reached the Fieldlink, only the Asset can confirm its outcome.

See [Core's Task rules](../core/docs/core.md#tasks) for requests, replacement, cancellation at each handoff and late reports.
