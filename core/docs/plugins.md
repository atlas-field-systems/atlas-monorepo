# Plugins and Core

How Plugins and Core work together.

## Kinds

A Plugin can work in the background, take jobs, or both.

- Background: does its own work, such as sending Observations from a feed.
- Jobs: someone asks it to do something, such as "monitor ADS-B traffic in this area" or "check if this ship is on AIS".

## Identity

Core assigns a Plugin ID such as P3 for the Run and credits its Observations and Tasks to that ID. A restart during that Run restores the same ID, jobs and Observation thread numbering. A new Run starts a fresh registration.

- In a normal Run, Core recognizes the Plugin by its API key.
- In a local open Run, the Core CLI supplies the same local ID each time it starts that installation. Two installations with the same display name stay separate. The local ID carries no credentials.

## What a Plugin can do

A Plugin uses the [Atlas client library](api.md#client-library) to see the whole shared picture, watch for its jobs and submit results. Core checks each request. The Plugin has no direct access to Core's memory or storage. It can send [Observations](../../protocol/README.md#observation), upload files and edit geo features. Controlling an Asset requires [May command Assets](core.md#plugin-permissions), which is off by default. A Plugin has no admin powers.

## Running

Each Plugin runs in its own Docker container next to Core. The Core CLI installs, configures, starts, stops and removes Plugins.

- **Install**: the Admin gives the Core CLI a Docker image name and, for normal Runs, the Plugin's API key. The CLI saves a stable local ID for this installation, pulls the image and reads its labels. A new Plugin starts switched off.
- A Plugin image carries two **labels** for its Atlas API version and its settings list (name, label, kind and default). Kinds are text, number or choice, as for job options.
- **Settings**: the Core CLI asks for each setting at install, and again when the Admin edits them. The Plugin's name is one of its settings, defaulting from the image. The Core CLI owns Plugin settings. Core never stores them. Settings apply when the Plugin restarts.
- **Start**: the Core CLI supplies Core's address, the CA file path, settings and the appropriate registration identity as environment variables. For an open Run only, the CLI starts the Plugin container on [Core's network stack](https://docs.docker.com/engine/network/#container-networks) so it can reach Core on loopback. Core stays local.
- **With Core**: starting Core starts every installed Plugin that is switched on, and stopping Core stops them. Switching a Plugin off stops it, and it stays stopped until switched on. Switching it on starts it right away if Core is running, or with Core's next start. If a switched-on Plugin's Atlas API version doesn't match Core's, Core starts without it and the Core CLI names it.
- **Update.** An Admin explicitly updates an installed Plugin through the local Core CLI. Check the installed image label each time. If the Atlas API versions differ, identify the Plugin and the component that needs updating.

## Jobs

Plugins describe their own jobs. To send an Asset a Task, even as part of a job, a Plugin uses the same [Commands](../../protocol/README.md#commands) as the Interface.

- Each Plugin declares the job types it takes, only at registration. For each one it says what to select (an area, a point, or a record such as an Observation thread, Asset or geo feature) plus simple options (text, number, or a choice). The Interface builds the job form from that. Selecting a Track waits until fusion exists.
- Each job type is either once (runs and finishes) or ongoing (runs until someone stops it).
- Operators, Admins and other Plugins can start and cancel jobs. Observers can inspect the results.
- Core refuses a job that does not match its declared type.
- A Plugin watches its own jobs in its local copy of the picture. For example, a building search reads its target area there and submits the resulting shapes through the API.
- A job starts pending. The Plugin accepts it by reporting running, carries it out, then reports done, failed (with a reason) or cancelled. It reports running before done, and may report failed or cancelled straight from pending. Cancel on an ongoing job means stop. Wait for the Plugin's report to confirm cancellation.
- A Plugin may run jobs side by side or one at a time. Jobs it has not accepted stay pending. Jobs have no reorder.
- Contact works as for Tasks (see [Contact and waiting](core.md#contact-and-waiting)). A job for a disconnected Plugin stays pending. While the Plugin is out of contact, its jobs show as stale. Core never changes a job's state on its own.
- When a Plugin connects, it finds its own pending and running jobs in the picture. It carries them on, or reports them failed with a reason.

## Job results

Results come in two kinds:

- **Shared facts**, such as a ship Observation. These go into the shared picture as ordinary records, credited to the Plugin. A job can also return a short text answer, such as "Yes, on AIS as vessel X". On an ongoing job, a new answer replaces the old one.
- **Working results**: temporary and mainly for whoever asked, such as every building in an area. These are attached to the job. Each time the Plugin sends working results, they replace the job's whole set. It may send them until the Run ends, also after its final state report.

The shared job record includes its type, target, options, state, any cancellation request, short answer and result count. A returning Plugin can pick up its work from the record. The Interface fetches the working results when someone opens the job and draws them on the map.

- Everyone sees every job. Anyone who opens a job sees all its results.
- Whether a job opens automatically for the person who gave it is that person's setting in the Interface.
- A working result has the same fields as a geo feature: shape, label, optional note and colour. Operators and Admins can save one to the shared map. That creates a geo feature credited to the person who saved it.
