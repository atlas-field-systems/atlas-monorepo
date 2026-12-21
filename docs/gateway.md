# Gateway and Core

Assets always connect through a [Gateway](https://github.com/atlas-field-systems/atlas-gateway), even over IP. Core sees Atlas Protocol messages and Asset IDs. Local addresses and delivery stay with the Gateway and its Fieldlink.

## Identity

In a normal Run, Core ties each Gateway ID to its [API key](core.md#api-keys). Reconnecting with the same key during the Run preserves the Gateway's Assets and Tasks. A new key or Run means fresh registration.

## Registering an Asset

The Gateway submits the Asset's name, description, and available Commands. Core returns the Asset ID and [last Observation thread number](protocol.md#ids). Only the same Gateway can reuse that Asset ID during the Run. Moving to another Gateway means a new Asset ID and an empty queue.

## What flows each way

- Core sends each Gateway only its own Assets, Tasks, and queues. The initial picture and subsequent changes carry the wanted queues, cancel requests, and requested settings.
- The Gateway sends Asset reports, contact, available Commands, applied settings, actual queues, Task updates, Observations, and files.

## Contact

Core tracks the [Gateway heartbeat](protocol.md#contact). While a Gateway is unreachable, Core marks its Assets out of contact and their Tasks stale. On reconnect, Core uses the last reported contact for each Asset until the Gateway sends an update.
