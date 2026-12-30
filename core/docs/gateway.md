# Gateway and Core

A [Gateway](../../gateway/README.md) connects to Core over IP. Its Fieldlink handles the network or radio between it and the Assets. Even a rover on Core's Wi-Fi goes through a Gateway.

## Identity

Each saved Gateway keeps the Fieldlink chosen during local setup. To use a different Fieldlink, start a separate Gateway with its own registrations.

In a normal Run, Core authenticates each Gateway by its own [API key](core.md#api-keys) and assigns a Gateway ID. Reconnecting with the same key within the Run preserves the Gateway's registrations and work. A new key or Run requires fresh registration.

In a local open Run, the client reconnects a disconnected Gateway using the ID Core assigned for that Run. Its registrations and work stay with it.

Core trusts the Gateway to introduce Assets. The Fieldlink handles discovery, connection and mutual authentication on that side. Core needs no separate Asset credentials. Local addresses and link details stay there.

## Registering an Asset

The Gateway connects with the [Atlas client library](api.md#client-library). It relays the name, [fixed description](../../protocol/README.md#asset-description) and current Command availability supplied by the Asset through its Fieldlink. The [API version check](api.md#version-check) ends at the Gateway. Core returns the Asset ID and [last Observation thread number](api.md#ids). Only the registering Gateway can reuse that ID during the Run. Moving to another Gateway means a new Asset ID and an empty queue.

## What flows each way

| Direction | Responsibility |
| --- | --- |
| Core to every Gateway | The complete [shared picture](core.md#shared-picture) across Gateways, then complete updated records. On request, supply any shared operational data, including active Run history, files, Plugin Job results and map data. Exclude operator identities and administrative data. |
| Registering Gateway to Core | Contact, reports, available Commands, confirmed queues, Task updates, applied settings, Observations and files for its own Assets. |
| Gateway to Core about itself | Health, active Fieldlink, diagnostic descriptions and values, configurable settings and the result of each management request. |

Visibility and delivery are separate. When Gateways A and B both see a Task for a rover registered through A, only A delivers it. A sends the [current running and waiting Tasks](../../gateway/docs/gateway.md#how-work-reaches-the-rover), outstanding cancellations and requested settings when contact returns. Apply the [cancellation rule](core.md#cancellation) before handing work to the Fieldlink.

## Contact

Core tracks the [Gateway heartbeat](api.md#contact) independently of reported health. The Gateway can be online with its radio unavailable. When Core loses contact with a Gateway, it marks that Gateway's Assets out of contact and their work stale. On reconnection, use the last reported Fieldlink contact until the Gateway updates it.

## Report delivery

The Fieldlink handles buffering until reports reach the Gateway. The Gateway saves undelivered reports to disk until Core receives them or the Run ends. Losing Core connectivity stays local to the Gateway.

On reconnection in the same Run, Core sends a fresh picture. Forward the latest reports first, then fill earlier gaps. The Gateway signals catch-up separately for each Asset until both its own backlog and the Fieldlink's have cleared. Core records late data at [event time](core.md#history). Discard outstanding reports when their Run ends.

## Remote management

An Admin uses the Interface to manage an online Gateway. Core checks the requester's role and relays the requested action to that Gateway. It never queues configuration for a disconnected Gateway. The Gateway receives the action without the operator's identity.

- The Gateway describes remotely editable settings for itself and its Fieldlink. It flags changes that require a restart. An Admin can change these settings or restart the Fieldlink or Gateway. Fieldlink selection stays local.
- The Gateway applies changes and reports the outcome. It owns persistence. Saved configurations survive Runs, temporary ones last for the instance's lifetime.
- When the Gateway itself restarts, Core waits for it to reconnect in the same Run and report the result. Core never sends the request again. A disconnect leaves edits and Fieldlink restarts with an unknown outcome. A Core restart or Run end closes every outstanding request as unknown.
- Core records who requested what, when and whether it succeeded. The Gateway's reported values drive the Interface. Credentials stay out of the log and shared picture.
- Installation, initial setup and everything governing the Core connection stay [local](../../gateway/docs/cli.md#configuration), including the address, API key and trust settings.
