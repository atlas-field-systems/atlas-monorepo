# Core

Core owns the facts for one field operation. It can run with no clients connected. Each operation is a [Run](api.md#run), which lasts until an Admin ends it. Core can stop and start again without ending the Run.

## What Core does

Core authenticates connections, registers systems and assigns IDs. It accepts reports and authorized requests, computes Observation regions, stores files and serves map data. It tracks contact separately from the age of each report.

Core builds the [live picture](#shared-picture), [history](#history) and [activity feed](#activity-feed) from the [Run log](#run-log). An Interface can show where a rover is now, what happened at a gate earlier and who asked it to move.

## Run log

Core writes each accepted change to an append-only text file before applying it to the live picture. It also logs each Command it refuses and the reason it gave the caller. Each entry records the source and when Core accepted the change or refused the Command. Actions identify the signed-in user, the originating Interface in an open Run, a Plugin or a Gateway. Core records its own decisions too, such as declaring a Gateway out of contact after the heartbeat timeout. Keep accounts, credentials and secrets out of the log.

Record the original event time as well as the time Core learned about it. For example, a Position measured at 10:02 and received at 10:07 belongs on the trail at 10:02. The receipt time explains why the operator could only see it after 10:07. The [diagnostic logs](systems.md#logs) show the intervening steps.

## Restarting Core

If Core crashes, Docker restarts it and Core resumes the same Run. Stop and End Run and stop both leave Core stopped.

On restart, Core rebuilds the active Run from its log. The Run keeps its original start time. Assets, Gateways and Plugins keep their IDs. Tasks, queues, trails and shared map edits come back as they were. Systems show out of contact until they reconnect. The log records each start, so history shows the gap. Restoring work does not issue it again. The Gateway reconciles the [current queue and cancellations](../../gateway/docs/gateway.md#when-a-rover-returns) with the Asset.

For example, Core restarts while a rover is driving. The rover keeps going. When its Gateway reconnects, the rover has the same ID and the same running Task, and the operator can still cancel it. Positions measured during the gap fill in the trail.

## History

Core alone reconstructs the history of the active Run. An Interface or Gateway requests the relevant data when needed. Gateways get the same operational facts without operator identities or administrative information.

- Reconstruct a selected Asset's state at an instant using the events that had happened by then. Include contact, measurements and Task state.
- Keep requests and responses on one timeline. Show refused Commands alongside accepted ones with the time and reason Core gave for each refusal.
- Add late reports at their original event times. Keep the newest measurement of each kind live. A late Position fills a gap in the trail without moving the live marker backwards.
- If a Position is more than five seconds ahead of Core when it arrives, keep both timestamps on the trail and leave the live marker at its last Position. Core uses the recorded receipt time for the same check on restart.
- Track catch-up for each Asset separately. Its Gateway reports when both the Fieldlink and Gateway have finished forwarding that Asset's outstanding reports. Contact, report age and history completeness are independent.

The Interface can inspect those records without interrupting live updates. History closes when the Run ends. See [Between Runs](#between-runs).

## Activity feed

Core derives one chronological feed for Interfaces from the active Run log. A late arrival can request earlier events. Include connections, Task changes, operator actions, shared edits and configuration changes with their actors and times. Keep routine Positions and battery readings in history. The [Interface](interface.md) handles filtering, links and notifications.

## Asset requests

Core checks the caller's permission, the Asset's [declared support](../../protocol/README.md#asset-description), the inputs and the declared operating limits before accepting a Command or Setting. A refusal gives a reason and leaves the Asset's state and work unchanged. Core accepts an otherwise valid Task even if the Asset is offline or lists the Command as unavailable. [Deleting the Gateway key](#api-keys) blocks new Tasks.

## Tasks

| State | Who confirms it | Meaning |
| --- | --- | --- |
| Pending | Core | Core accepted the request. |
| Queued | Asset | The Task is waiting in its queue. |
| Running | Asset | Execution started. |
| Done | Asset | Work finished. |
| Failed | Asset | The Asset refused the Task or execution failed. Include a reason. |
| Cancelled | Core, Gateway or Asset | The [handoff rule](#cancellation) determines who can confirm. |

Core keeps two [queues](../../protocol/README.md#tasks-and-queues) per Asset. The wanted queue records what operators or Plugins asked for. The confirmed queue records what the Asset reported through its Gateway.

- New Tasks join the end. A pending Task for an offline Asset waits for contact. It has no timeout and cannot carry over to another Run.
- A running Task comes first in both queues. Reordering affects only waiting work. Finished Tasks leave the queue and remain in the picture.
- Operators, Admins and [permitted Plugins](#plugin-permissions) can request work, reorder, cancel, pause and unpause. An update to a running Task can include a new reason.
- The Asset controls execution and reports the outcome. A connection loss alone does not tell Core what the Asset did. The Asset decides how to recover after a reboot.

### Do it now

Core [checks the replacement request](#asset-requests) before changing anything. A refusal leaves both queues and every existing Task alone. On acceptance, Core records one decision and publishes one update. It requests cancellation of every previously unfinished Task for that Asset and appends the replacement as pending to the wanted queue.

The [handoff rule](#cancellation) applies to each old Task. The new request can be accepted while the Asset is still confirming what happened to earlier work.

### Late Task reports

Core saves every Task state and queue report in [history](#history) at its event time. Event time determines the latest state for each Task and the latest confirmed queue for each Asset. Only pending Tasks can become queued from a queue report.

Done, failed and cancelled are final. A late report cannot change the outcome or put a finished Task back in either queue. For example, a running report from 10:02 that arrives after a 10:05 completion fills in the history. The Task stays done.

The same available reports must yield the same running Task and queue in live updates, fresh snapshots, history and after restart. During catch-up, an earlier running report cannot restore an old queue head after newer work finished. Leave the earlier outcome unresolved until confirmed.

Keep the original event and receipt times. If an Asset clock places a Task report before the request that created it, apply that report to history starting at creation. A completed Task must still appear completed.

### Cancellation

A cancellation is final as soon as the system responsible for the Task can confirm it.

| At the time of cancellation | Outcome |
| --- | --- |
| Core knows it never sent the Task to the responsible Gateway | Core cancels immediately. It sends no delivery request for that Task or its cancellation. |
| The Gateway knows it never handed the Task to the Fieldlink | The Gateway drops it and confirms cancellation to Core. Neither message crosses the Fieldlink. |
| The Task may already have reached the Fieldlink | The Gateway forwards the cancellation. The Interface shows **Cancel requested** until the Asset reports the actual outcome. |

Record when cancellation was requested and who confirmed it in the Run log. Pending alone does not establish where a Task is. The live picture records the outcome for everyone, even when delivery was unnecessary.

## Contact and waiting

When contact drops, Core marks the queue and every unfinished Task for that Asset stale, including Tasks outside both queues. A Task last reported running can still await an outcome after another Task takes its place or a later confirmed queue leaves it out. Keep its last report in history and leave it out of the current queue until the Asset reports the outcome.

For example, Scout reports T1 running and then reports an empty queue. T1 stays in the wanted queue so the operator can see the request and cancel it. If T2 starts in the same millisecond as that queue report, Core applies the queue first and puts T2 at the head. T1 keeps its place while the operator reorders waiting Tasks. The Gateway leaves T1 out of delivery and still forwards its cancellation.

Contact returning clears the stale flags. The Interface shows **Awaiting Asset** while requested and confirmed queues or settings differ, or while cancellation awaits an Asset response. An offline Interface cannot submit work, even for an online Asset.

## Roles

| Role | Permissions |
| --- | --- |
| Observer | Inspect the operational picture, history, activity, files and Plugin results. No shared edits or work requests. |
| Operator | Observer access plus Tasks, Plugin Jobs, shared map edits and file management. |
| Admin | Operator access plus ending the Run, accounts, API keys, map providers, operating area, individual Interface disconnection and [online Gateway management](gateway.md#remote-management). |

People can change their own passwords. Agents testing the Interface use the same accounts and permissions as people. [Open Runs](api.md#run) skip login for local tests. Plugins need [permission to command Assets](#plugin-permissions). Gateways relay work for their own Assets and report the results. A program key belongs to one kind of client.

The Core CLI creates the first Admin during installation. The username defaults to `admin`. If the installer leaves the password blank, the CLI generates a unique random password and shows it once during local setup. Keep passwords out of logs.

## Accounts

- An Admin can create an account (username, password, role), reset its password, change its role and delete it. Each of these ends that person's open sessions.
- Only an Admin can list accounts. The list shows usernames and roles.
- Things a deleted person made keep their username.
- Core stores usernames in lowercase, so they are unique whatever the case.
- On the Core machine, the Core CLI can reset any account's password, which ends its sessions, or create another Admin. This is the way back in when no Admin can sign in.

## API keys

- Only an Admin can create a key. The Interface sends the program kind (Gateway or Plugin) and a label through the shared client. For a Plugin, the Admin pastes the key into the Core CLI when installing it.
- A key is shown once. Core stores only a hash of it. The key list shows label, kind, creation time and the Gateway or Plugin that used the key this Run, never the key.
- An Admin can delete a key. Core closes that program's connection straight away. A Gateway's Assets go out of contact. Core then refuses new Tasks for those Assets and new Plugin Jobs for that Plugin.

## Plugin permissions

Only an Admin can grant **May command Assets** in the Interface. The permission is off by default. In a normal Run, the permission belongs to the Plugin's API key. In an open Run, it belongs to the [registered Plugin](plugins.md#identity) for that Run only.

Core checks the permission for each request to create or replace Tasks, reorder or cancel work, pause or unpause an Asset. Without it, Core refuses the request before making any change. Plugin Jobs, Observations, files and geo features keep their existing rules.

## Settings

- Core's config file holds only what Core needs to start: port, data folder, certificate (see [Certificates](systems.md#certificates)), allowed Interface addresses and an optional network address. The Core CLI edits it.
- Core accepts connections from its own machine and, if configured, the network address used by remote clients. An open Run always stays local.
- Admins set the tile provider, terrain provider and operating area in the Interface. Core saves these settings.
- Plugin settings belong to the Core CLI. See [plugins.md](plugins.md#running).

## Between Runs

An Admin selects **End Run** in the Interface or the local Core CLI. Core closes the log and normally starts the next Run immediately.

For maintenance, choose **End Run and stop** in the Core CLI. This closes the log and leaves Core stopped. The Admin can then update Core or switch between open and authenticated modes. The next start begins a fresh Run.

The CLI refuses either change while a Run is active, even if Core is stopped. Stopping Core alone preserves the Run for [restart](#restarting-core).

Before a Run ends, the Admin sees every unfinished Task and can cancel it first. The list shows each [cancellation](#cancellation) until Core, the Gateway or the Asset confirms the outcome. The Admin can end the Run with work still unfinished. Ending a Run does not stop a moving Asset. The Core CLI shows the same list and asks before continuing. Cancelling happens in the Interface.

| Carries over | Starts fresh |
|---|---|
| Accounts and passwords | Login sessions |
| API keys and their Plugin permissions | Gateway, Asset and Plugin registrations |
| Core settings | Tasks, queues and Asset settings |
| Map cache and operating area | Observations, geo features and files in the picture |
| ID counters | Shared picture |

The completed Run's timestamped text log and uploaded files stay together on Core. Administrators can open the archive locally for inspection or delete it manually. There is no automatic deletion. Tests and agents can compare the archive with each system's diagnostic logs.

Closed Runs never receive late reports. Core has no archive browser. Pending work from a closed Run never enters a new Run. Saved Gateway configuration stays on the Gateway. The map cache and setup persist.

## Shared picture

Core publishes the current records through the [Atlas API](api.md#shared-state). Core alone calculates the effect of each accepted change. For example, when an Asset confirms a queue, Core marks the included pending Tasks as queued, updates the confirmed order and determines whether the Asset still owes a response. It sends the resulting records together.

Every Gateway, Interface and Plugin receives the complete picture it can see. Core keeps operator identities and administrative information out of Gateway data, including history and on-demand replies. Core sends management instructions only to the affected Gateway.

| Record | What stays live |
| --- | --- |
| Gateway | ID, name, registered Asset IDs, contact, last contact, active Fieldlink, health and reported diagnostics |
| Asset | ID, name, fixed description including limits, contact, catch-up state, available Commands, latest reports with times, requested and applied Settings |
| Task and queues | Requests, current states including finished Tasks, wanted and confirmed order |
| Observation | Latest sighting per thread and its region |
| Track | Current estimate and the Observations behind it, once [fusion](#tracks) is built |
| Map feature or file | Shared shape or file details, including deletion records |
| Plugin | Contact and declared Plugin Job types |
| [Plugin Job](plugins.md#plugin-jobs) | Target, options, cancellation request, state, short answer and result count |
| Operating area | Outline and download progress |

Keep the creator on Tasks, Plugin Jobs, geo features and files. Credit a file from an Asset to its Asset ID. Disconnected systems and finished work remain visible for the Run. Core tracks [Interface sessions](interface.md#login) separately for presence and attribution. File contents, terrain, tiles, detailed Plugin Job results and earlier events are available from Core on request.

## Repeat Observations of one thing

Core keeps the latest [Observation](../../protocol/README.md#observation) in each thread by observed time, including any affiliation, velocity and confidence. It stays in the picture until replaced or the Run ends. The Interface can request earlier sightings to draw a trail.

## Observation region

Core computes a region from the [Observation](../../protocol/README.md#observation) and its margins. Core stores the GeoJSON outline alongside the original measurement so clients can draw it directly.

| Form | Outline |
| --- | --- |
| point | North/south bounds from latitude error and east/west bounds from longitude error |
| bearing | A wedge from the sensor origin spanning the bearing plus or minus its margin, out to the sensor's maximum range |
| bearing-range | From the sensor origin, the bearing plus or minus its margin, at the distance plus or minus its margin |
| range | A ring around the sensor origin at the distance plus or minus its margin |
| area | Expand the GeoJSON `Polygon` by the margin. Fill any space enclosed when a gap closes to keep one outline. |

A point or area with an altitude gets a height range of that altitude plus or minus its altitude error. Without an altitude, it is on the ground.

For camera, thermal, lidar, radar and human sensors, Core checks the ground every 10 meters along bearings at most 1° apart. It fills in between checks and uses the sensor's reported altitude or the ground height at its origin. For rf, acoustic and other sensors the full wedge stays.

- Without elevation, each ray stops where the ground first rises above the sensor's altitude. A fully blocked ray has zero range.
- With elevation, Core finds the nearest and farthest visible ground within the angle and its margin on each bearing. Range is measured along the line of sight. A ridge hides lower sight lines behind it. Core joins the far points and returns along the near points, so one outline can include hidden ground between visible slopes. Bearings with no visible ground contribute no points. If none see ground, the full wedge stays.

Core shares the full wedge immediately so the next Position can pass through. When terrain changes the outline, Core logs the refinement against the original sighting and shares the updated record. Without terrain the full wedge stays. History and restart use the recorded outlines.

## Tracks

An Observation is one sighting from one source. A Track represents one physical object. A single sighting can start a Track even when the source only knows a direction. Core will own the shared identity and the estimate operators see.

- Core runs a replaceable fusion engine. A capable Asset can run the same engine locally and update its own estimate for an assigned Track without waiting for Core.
- Core records Tracks in the Run log and shares them in the picture. The map shows them alongside Observations.
- Each Track lists the Observations it was built from. Observations stay as reported and never point to a Track.

Fusion comes after the current [rehearsals](build.md#rehearsals). The [draft Track](../../protocol/README.md#tracks) illustrates the shared estimate and links to its sightings. The [ridgeline scenario](observations.md#the-truck-behind-the-ridge) explains how an Asset could look for a Track offline and contribute new evidence on return.

## How Core judges contact

- A Gateway is in contact while its heartbeat keeps arriving. See [gateway.md](gateway.md).
- Plugins and Interfaces are judged the same way as a Gateway.
- Core uses the contact report from the Asset's Gateway. An Asset behind an unreachable Gateway is out of contact.
- Asset contact is unknown until the Gateway's first contact verdict. A measurement alone cannot establish contact.
