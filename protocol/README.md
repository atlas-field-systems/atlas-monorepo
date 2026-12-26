# Atlas Protocol

The Atlas Protocol defines what Assets can do and what their data means across Atlas. The [Atlas API](../core/docs/api.md) carries that information between Core and its clients over IP. Each [Fieldlink](../gateway/docs/fieldlinks.md) chooses how to carry it between a Gateway and its Assets.

## Asset description

At registration the Asset declares its type, supported [Commands](#commands), [Reports](#reports) and [Settings](#settings), and its operating limits. These stay fixed for the Run, including across reconnects. The Gateway passes the declaration through to Core.

The supported types are `quadcopter`, `fixed-wing`, `rover` and `sensor`. [Integrate each new type explicitly](../core/docs/build.md#changing-asset-support). Any supported type can combine any of the capabilities in this catalogue. For example, two rovers can both report Position while only one reports Battery.

Each Command, Report or Setting is a capability. Define its inputs or values, units, behavior and applicable limits here when a real Asset needs it. The Asset implements the behavior, including any device-specific adaptation.

### Operating limits

An Asset can declare `maxAltitude`, its ceiling in meters above sea level (EGM96). Core accepts a requested altitude at or below that ceiling for `move-to` and `takeoff`. It refuses a higher altitude before changing any work. If the operator omits altitude, the [Command](#commands) keeps its usual behavior.

Every limit has one name, unit and set of Commands in this catalogue. Core refuses a registration containing an unknown limit and names it in the reply. An Asset with no limits declares an empty set.

### Command availability

The Asset also lists which supported Commands it would accept now. It sends this list at registration, when it changes and on reconnect, never on a timer. This is a hint for the Interface. Core checks support and limits independently of availability, even when the Asset is offline.

## Units and coordinates

- Geographic points use latitude and longitude in degrees. Distances are in meters.
- All altitudes are in meters above sea level (EGM96), including terrain heights. Headings and bearings are in degrees from true north.
- Timestamps use UTC to the millisecond.

## Commands

| Command | Inputs and behavior |
| --- | --- |
| `move-to` | Move to a geographic point. Altitude is optional. Omit it to keep the current altitude. |
| `takeoff` | Take off with an optional altitude. |
| `return-home` | No inputs. The Asset knows its home. |
| `land` | Land without inputs. |

## Settings

`pause` is on or off. While paused, the Asset holds position, suspends its current Task, keeps its queue and starts nothing new. The Asset reports the value it applied. A request alone does not confirm a change.

## Reports

The Asset sets its reporting rate and timestamps each Report at measurement. The newest measurement of each kind replaces the previous one in full. For Observations, keep the newest sighting per thread. Omit unknown values. Zero is a measurement. The Gateway reports [contact](../core/docs/api.md#contact) separately.

| Report | Meaning |
| --- | --- |
| `position` | Latitude, longitude, altitude and heading in the [standard units](#units-and-coordinates). |
| `battery` | Charge remaining as a percentage. |
| `setting` | The Setting the Asset applied and its value. Declaring a Setting includes this Report. |
| `camera` | Bearing from true north, independent of Asset heading. Elevation in degrees from the horizon, negative down. Report horizontal and vertical fields of view in degrees. Both can reach or exceed 180°. |
| `observation` | [What a source detected](#observation), when and where. |

## Observation

Each Observation identifies its source (Asset or Plugin), thread, observed time, kind, sensor and location. It can include a free-text note. Use the time the source observed it. A late ADS-B packet keeps the time the plane sent it.

- Kinds are person, vehicle, vessel, aircraft, animal and other. Adding a shared kind changes the API.
- Sensors are camera, thermal, radar, rf, acoustic, lidar, human and other.
- Add structured details with the first Plugin that needs them. Give values Core or fusion must understand a named API field. Details only people read, such as the call sign UAL123, go in a labelled list without an API change.

Each source groups sightings of the same thing into a thread. Even a one-off sighting has a thread. The source numbers its own threads, including offline, and starts fresh each Run. See [thread IDs](../core/docs/api.md#ids). Core will combine sightings from different sources into [Tracks](../core/docs/core.md#tracks).

Each location includes a margin of error in meters for distances and degrees for bearings. Directions and ranges start at the point of measurement.

| Form | Location |
| --- | --- |
| point | An exact spot |
| bearing | Direction and the sensor's maximum range |
| bearing-range | Direction and distance |
| range | Distance only |
| area | A region |

Point and area allow an optional altitude and vertical margin. Core adds the [Observation region](../core/docs/core.md#observation-region), one outline showing where the detection could be. Without a height range it lies on the ground. With a lowest and highest altitude it occupies that block of air.

## Tasks and queues

A Task is one Command for one Asset. The Asset works out the steps and owns execution. Atlas has no multi-step plans.

- The wanted queue gives the requested order. A reorder lists every Task in that queue. The Asset reports its entire queue and the time that order took effect. In both queues the running Task comes first, then waiting Tasks in order.
- A Task starts pending. Its appearance in the Asset's queue confirms it was queued. The Asset reports running, done, failed or cancelled with the time it entered that state. A reason is required for failure and optional otherwise.
- If the Asset first receives a Task and its cancellation together, it skips execution and reports cancellation. Once work may have reached the Fieldlink, only the Asset can confirm its outcome.

See [Core's Task rules](../core/docs/core.md#tasks) for requests, replacement, cancellation at each handoff and late reports.
