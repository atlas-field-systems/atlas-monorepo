# How a Gateway connects Assets to Core

A Gateway runs wherever it can reach its Assets. A radio Gateway sits near its radio. An IP Gateway can reach remote Assets over a private network. Each instance connects to one Core over IP and loads one [Fieldlink](fieldlinks.md) inside the Gateway process. You can run several independent [Gateways on the same computer](cli.md).

Core assigns a Gateway ID at registration. The Gateway includes that ID in subsequent requests to Core. The Asset never needs it. If Core rejects a saved ID, the Gateway registers again without it.

## How a rover appears in Atlas

1. The Fieldlink accepts the rover's connection and gives the Gateway a [local identity](fieldlinks.md#local-identity), such as radio address `42`.
2. The rover supplies its Protocol version, name, type, supported reports, settings, and Commands. It also lists the Commands it can accept right now.
3. The Gateway checks that the rover speaks the same [Atlas Protocol version](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md#version-check). It refuses a mismatch and names both versions.
4. The Gateway automatically registers the rover with Core. If it already knows this rover in the current Run, it includes the existing Asset ID. The radio address stays local.
5. Core returns an Asset ID such as `A7` and the last Observation thread number it has seen for that Asset.
6. The Gateway maps `42` to `A7` and sends the ID and thread number back to the rover. The rover can now number its own Observation threads.
7. The Gateway sends Core the Fieldlink's initial contact verdict (`yes` or `no`) and reports each change. A new Asset's contact stays unknown until that first verdict, even if it has reported a Position.

The operator sees the rover in Atlas without adding it by hand. The Gateway uses the same steps for a simulated rover.

## How work reaches the rover

Core sends the Gateway a picture of its own Assets, Tasks, and queues, then sends changes. The wanted queue lists Task IDs in order. The Gateway looks up each Task in the picture and gives the Fieldlink the whole queue with each Task's ID, Command, and inputs.

After registration and whenever contact returns, the Gateway sends the current queue (even if empty), outstanding cancel requests, and requested settings. It does this even if nothing changed. While connected, it sends the whole queue whenever the order or contents change and relays cancel requests and setting requests as they arrive.

The Gateway makes no decisions for the rover. The rover owns its actual queue. It decides how to run, refuse, or cancel a Task. The Gateway relays the rover's queue, Task updates, available Commands, applied settings, reports, Observations, and files to Core.

## When a rover returns

A connection drop alone preserves the rover's work. On reconnect, the rover refreshes its list of available Commands.

After a reboot in the same Run, the rover re-registers and waits for the first wanted queue. It reports every Task in that queue as failed with the reason `rebooted`, including Tasks sent during the reboot. If that first queue is empty, the next Task is new work.

## When an identity changes

An Asset uses one Fieldlink and one Gateway at a time. If the rover switches from a Wi-Fi Gateway to a LoRa Gateway, it registers as a new Asset, even in the same Run.

| Event | What the Gateway does |
| --- | --- |
| The Asset reboots during the same Run | Registers the Asset again with its existing ID and current description. |
| The Gateway restarts during the same Run with the same key | Reads its Gateway ID and local identity mappings from a file and reconnects. Assets keep their IDs and Tasks. |
| Core starts a new Run or the Gateway uses a new key | Registers again and asks each connected Asset for its current description. Core assigns new IDs. |

Whenever an Asset gets a new ID, it safely stops any running Task as it would for a Cancel. It clears the rest of its queue and leaves old Task IDs behind.

## When the connection to Core drops

Core tracks the [Gateway heartbeat](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md#contact) independently of the Fieldlink. The Gateway keeps unsent messages in memory. When it reconnects to the same Run, Core sends a fresh picture and the Gateway sends the messages in order. Core can count a resent message twice.

The Gateway also [sends the current work](#how-work-reaches-the-rover) to each connected Asset, including requests made while the Gateway was offline.
