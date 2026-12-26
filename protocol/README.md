# Atlas Protocol

The Atlas Protocol defines what Assets can do and what their data means across Atlas. Plain-English rules live here. Normative **JSON Schemas (Draft 2020-12)**, generated TypeScript types and validators, and valid/invalid conformance fixtures live in `protocol/` so the [Atlas API](../core/docs/api.md) and the [Fieldlink SDK](../gateway/docs/fieldlinks.md#fieldlink-sdk) compose the same definitions directly. Each [Fieldlink](../gateway/docs/fieldlinks.md) chooses how to carry that information between a Gateway and its Assets.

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

- Geographic points use **WGS-84** latitude and longitude in decimal degrees. Scalar points use named latitude and longitude fields. Polygon and area shapes use **GeoJSON (RFC 7946)** `Polygon` geometry (`[longitude, latitude]` coordinate order).
- Distances are in meters.
- All altitudes are in meters above sea level (**EGM96**), including terrain heights. External adapters (such as CoT/TAK, Lattice or native Fieldlinks reporting WGS-84 ellipsoid height / HAE) convert to and from EGM96 at the boundary. Never mix vertical datums inside Atlas Protocol.
- Headings and bearings are in degrees clockwise from true north in `[0, 360)`. (`0` is true north; `360` is invalid.)
- Timestamps use **RFC 3339 / ISO 8601** UTC strings to the millisecond (for example, `2026-12-25T02:00:00.123Z`). Radio Fieldlinks may encode timestamps more compactly on the link while preserving millisecond UTC precision.

## Commands

| Command | Inputs and behavior |
| --- | --- |
| `move-to` | Move to a geographic point. Altitude is optional. Omit it to keep the current altitude. |
| `takeoff` | Take off with an optional altitude. Omit it to use the Asset's default takeoff altitude. |
| `return-home` | No inputs. The Asset returns to its home and lands (or holds/loiters for fixed-wing). |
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

Atlas uses **MIL-STD-2525D/E (NATO APP-6)** for standard tactical classification and map iconography without forcing simple sensors to construct full codes:

- `affiliation` (optional): `friendly`, `hostile`, `neutral`, `unknown` or `suspect`.
- `sidc` (optional): a 20-digit MIL-STD-2525D/E Symbol Identification Code.

Simple sensors can omit both fields. When omitted, the Interface derives default MIL-STD-2525D/E symbology from the Asset type (defaulting to `friendly`) or Observation `kind` (defaulting to `unknown`).

## Observation

Each Observation identifies its source (Asset or Plugin), thread, observed time, kind, sensor and location. It can include a free-text note. Use the time the source observed it. A late ADS-B packet keeps the time the plane sent it.

- Kinds are `person`, `vehicle`, `vessel`, `aircraft`, `animal` and `other`. Adding a shared kind changes the API.
- Sensors are `camera`, `thermal`, `radar`, `rf`, `acoustic`, `lidar`, `human` and `other`.
- Optional classification fields: `affiliation` and `sidc` per [Symbology and classification](#symbology-and-classification).
- Optional track kinematics and freshness fields:
  - `velocity`: East–North–Up (**ENU**) velocity vector in m/s (`east`, `north`, optional `up`) with an optional margin of error in m/s.
  - `confidence`: detection confidence in `[0, 1]`.
  - `staleAt`: RFC 3339 UTC timestamp after which the sighting should be treated as stale if no newer sighting arrives on that thread.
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

- Protocol defines the Asset's Task outcome reports (`running`, `done`, `failed` or `cancelled`, with event time; a reason is required for `failed` and optional otherwise) and confirmed queue reports (ordered Task IDs with the time that order took effect). `pending` and `queued` are states Core computes in the [Atlas API](../core/docs/api.md).
- The wanted queue gives the requested order. A reorder lists every Task in that queue. In both queues the running Task comes first, then waiting Tasks in order.
- A Task starts pending in Core. Its appearance in the Asset's confirmed queue confirms it was queued.
- If the Asset first receives a Task and its cancellation together, it skips execution and reports cancellation. Once work may have reached the Fieldlink, only the Asset can confirm its outcome.

See [Core's Task rules](../core/docs/core.md#tasks) for requests, replacement, cancellation at each handoff and late reports.
