# How a Gateway connects Assets to Core

Each [Gateway instance](cli.md) uses the shared Atlas client library to connect to one Core over HTTPS and one secure WebSocket. The Gateway and Core must use exactly the same [Atlas API](../../core/docs/api.md) version. One [Fieldlink](fieldlinks.md) runs inside the Gateway process and communicates with the Assets.

## The shared picture

In a normal Run, Core authenticates the Gateway by API key and assigns it a Gateway ID. Core identifies the Gateway from its authenticated connection. The rover never needs it. Core trusts the Gateway to register Assets.

Core owns shared state. On each connection, Core sends the complete picture the client is allowed to see. It then sends changes in batches, with each changed record in full.

The shared client connects, reconnects, validates data and sends requests. It caches the picture and notifies the Gateway locally when records change.

Every Gateway sees the full live operation, including all Gateways, their Assets, reports, Tasks, queues, Observations, shared map features, file details and Plugin Job status.

The Gateway can request any shared operational data from Core. The shared client offers active Run history, file contents, map tiles, terrain and detailed Plugin Job results on demand. Core excludes operator identities and administrative data from the initial picture, changes and replies.

Gateways need no direct connection to one another or to Interfaces. Every Gateway sees a Task for rover `A7`, but only the Gateway that registered the rover acts on it.

## How a rover appears in Atlas

1. The Fieldlink accepts the rover and gives the Gateway a [stable local ID](fieldlinks.md#local-identity), such as radio address `42`.
2. The Gateway automatically registers the rover with its name, [description](../../protocol/README.md#asset-description) and available Commands. The rover declares support and limits once for the Run. On reconnect the Gateway reuses the existing Asset ID and description and relays fresh availability.
3. Core returns an Asset ID such as `A7` and the last Observation thread number it has seen for that Asset. The Gateway maps `42` to `A7` and gives the Asset ID and thread number to the Fieldlink for the rover. The radio address stays local.
4. The Gateway reports the Fieldlink's initial contact verdict (`yes` or `no`) and each change. Contact stays unknown until the first verdict, even if a Position has arrived.

The Gateway never infers capabilities from the type or implements their behavior. The rover chooses how to carry out each Command.

## How work reaches the rover

Core accepts Tasks for an offline rover. Pending work has no timeout. It remains valid until cancelled or the Run ends.

For each Asset it registered, the Gateway reads the [shared client's delivery order](../../packages/atlas-client/README.md#queue-work-and-request-pause). The current running Task comes first, followed by waiting Tasks in the requested order. The Gateway can request several Task handoffs at once and rechecks the queue after each reply. When Core has recorded all handoffs for the current queue, the Gateway gives the Fieldlink the complete order, outstanding cancellations and requested settings together. Each Task includes its ID, Command and inputs.

Stopping never waits for new work, because a late stop can't be taken back. The Gateway sends a pause, or a cancellation of work the Asset may already have, as soon as it arrives. It goes with only the Tasks already sent. New Tasks and a resume follow once their handoffs are recorded. For example, an operator adds a Task and then pauses a moving Scout. Scout pauses at once and receives the new Task afterward. After a Gateway restart or a lost handoff reply, the Gateway first checks Core's work history to learn what the Asset may have.

Scout applies cancellations first. A reorder that crosses a start report changes only the waiting order. Scout keeps the running Task first until it finishes, fails or is cancelled.

The rover owns its actual queue. Only it can confirm that work was queued or started. The Gateway relays the rover's queue, Task updates, available Commands, applied settings, reports, Observations and files to Core. Preserve the rover's event times on Task and queue reports through catch-up. Core uses them to [place late reports in history](../../core/docs/core.md#late-task-reports).

### Cancelling a Task

A pending Task may already be on its way. The Gateway records each handoff with Core before giving the Task to the Fieldlink. It remembers those IDs while running and checks Core’s work history on return. The last known handoff determines who can confirm cancellation.

| Where the Task reached | Who confirms |
| --- | --- |
| Core knows it never sent the Task to the registering Gateway | Core cancels it immediately and sends neither message. |
| The Gateway received the Task and knows it never gave it to the Fieldlink | The Gateway drops the Task and confirms cancellation to Core. Neither message crosses the Fieldlink. |
| The Task may already have reached the Fieldlink | The Gateway forwards the cancellation and the rover confirms the outcome. |

If the rover first receives the Task and cancellation together, it confirms cancellation without starting the work.

## When a rover returns

After registration and whenever contact returns, the Gateway sends the current delivery order, outstanding cancellations and requested settings. It sends them even if nothing changed or the queue is empty. The rover refreshes its available Commands.

The rover decides what to do with work in progress when it loses contact. Core marks its last known state stale and waits for confirmation. The Gateway infers no Task outcome from silence.

## When an identity changes

Each Gateway instance saves the Run it joined, its Gateway ID and its mappings from local IDs to Core's Asset IDs in a file. Restarting with the same key during the same Run preserves registrations and Tasks. A returning rover keeps its ID through that Gateway, including when it registers again after a reboot.

A rover uses one Fieldlink and one Gateway at a time. Every switch gives it a new Asset ID and an empty queue, including a return to a previous Gateway. Compare the assignment reported by the Fieldlink with the saved mapping. If the rover visited another Gateway, leave its old work with the old registration. The Gateway still confirms cancellations of unsent Tasks for that registration. On restart or reconnect it finds all its registrations in Core, even when the saved local ID now points to a different Asset.

A new key or Run also requires fresh registration. The Gateway asks connected Assets for their current descriptions. If Core still sees the old connection in the same Run, the [client retries with the same ID](../../core/docs/api.md#client-library).

The rover decides how to recover after a reboot. The Gateway waits for the actual outcome.

## When the connection to Core drops

Core tracks the [Gateway heartbeat](../../core/docs/api.md#contact). While the Gateway is unreachable, Core shows its Assets out of contact and their Tasks as stale. The Gateway handles the outage without notifying the Assets.

A Gateway started before Core retries every second. Once connected, the shared client handles reconnection. The Gateway keeps accepting reports while Core is away.

Before acknowledging a report to the Fieldlink, the Gateway writes and flushes a private JSON file, then renames it into place. Each file records the Run, Gateway ID, Asset ID, receipt time and original report. The temporary Gateway keeps these files in its own system temporary directory and removes it when stopped. The Gateway deletes each file after Core accepts the report. If the client rejects a reading or Core refuses it, the Gateway logs the report ID, source and reason, drops that report and continues.

On reconnect, the client refreshes its cache from Core. It sends the newest reports first, then fills gaps in the same Run. Core keeps measurement and receipt times, tracks catch-up per Asset and adds late reports to history without moving live state backwards.

The Gateway refreshes each connected rover’s available Commands and [sends current work](#when-a-rover-returns) again. If a handoff reply was lost, it checks Core’s work history before deciding who can confirm a cancellation.

An unanswered report stays in storage. Core may have accepted it just before the connection broke, so a retry can appear twice. Report IDs are for tracing only. For equal event times the Gateway keeps the original order because Core keeps the last arrival.

A Core restart [resumes the same Run](../../core/docs/core.md#restarting-core), so the Gateway keeps its undelivered reports and sends them when Core returns. When the Run ends, discard any that remain. When the next Run starts, the Gateway joins it automatically and [registers its connected Assets](#when-an-identity-changes). Core owns the lasting history.

## Health and diagnostics

Core tracks each Gateway separately and links it to its registered Assets. The Gateway reports its health independently of contact. For example, it can keep sending heartbeats while reporting that its radio is unplugged.

Each Fieldlink describes its own diagnostic measurements. The Gateway sends the descriptions and values through Core so the Interface can display them without knowing the radio or network.

IP reports the number of connected Assets. If discovery loses its network, the Gateway stays online with Core and reports unhealthy until discovery works again.

## Remote management

An Admin can inspect and change settings for an online Gateway and its configured Fieldlink through the Interface. The Admin can request a restart of either. Core relays requests only while the Gateway is online. It never queues changes for later.

The Gateway tells Core which settings the Admin can edit remotely. It marks changes that need a restart so the Interface can warn the Admin first. [Installation, setup (including Fieldlink selection) and all Core connection settings](cli.md#configuration) stay local.

The Gateway applies the change and reports the result through Core to the Interfaces. Core records the requester, change, time and outcome in the Run log. The Gateway saves its own configuration according to its [saved or temporary mode](cli.md#saved-and-temporary-gateways).

A Gateway running IP offers two settings. The diagnostic interval (1 to 3600 seconds, default 5) takes effect immediately. The IP file chunk size (1 to 1024 KiB, default 64) takes effect when the Fieldlink next starts. Smaller chunks give Positions and heartbeats more frequent turns on a slow link.

A Fieldlink restart leaves Core connected. A Gateway restart opens a fresh Core connection, using the same registration and management request ID. Systemd replaces the saved process. A foreground Gateway starts again in the same terminal and keeps its temporary folder until it stops. Both restarts succeed once the Gateway is online with Core and the Fieldlink is healthy. Check each Asset’s contact to see when it returns. The Gateway handles management requests in order. A single Gateway restart can answer several restart requests received before disconnecting.
