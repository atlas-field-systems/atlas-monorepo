# Fieldlinks

A Fieldlink connects a Gateway to Assets over one network or radio link. The Gateway end runs inside the Gateway and serves many Assets. Each Asset end serves one Asset. A simulated rover uses the same Fieldlink as a physical rover.

```text
Core
   ↕  Atlas API over IP
Gateway
   ↕  Complete queues, reports and other local exchanges
Fieldlink · Gateway end
   ↕  Link format over IP or radio
Fieldlink · Asset end
   ↕  Device format
Asset
```

Both ends preserve [Atlas Protocol](../../protocol/README.md) meanings. Only the Gateway connects to the [Atlas API](../../core/docs/api.md) on this path. An Asset can speak its native format and needs no Atlas client or version check.

## What the Fieldlink owns

- Access to hardware, discovery, connection and authentication in both directions. Each Fieldlink chooses the method and aims to minimize manual setup.
- Local identities and contact decisions for individual Assets.
- Encoding, compression, storage while disconnected, delivery and reconstruction of complete messages.
- Settings and diagnostic measurements for its network or radio.

A new Command, Report or Setting normally passes through the Gateway unchanged. A Fieldlink may need to update its encoding. For native formats it converts altitude to [standard units](../../protocol/README.md#units-and-coordinates) before forwarding. Any device-specific adapter belongs in Asset software, outside Atlas.

For example, the Gateway hands over the whole wanted Task queue. IP might send it in full. A radio might send only changes and rebuild the complete queue at the Asset end.

In the other direction, the Asset sets its reporting rate. Its responsibility for delivery ends when its local Fieldlink accepts a report, even while disconnected. When contact returns, the Fieldlink forwards the newest reports first, fills earlier gaps and signals when it has caught up for each Asset. On receipt, the Gateway [takes over delivery to Core](gateway.md#when-the-connection-to-core-drops). The Asset's own log is separate from delivery storage.

Keep buffered reports with their original Run. A Core restart preserves the Run. Once the Gateway reports a new Run, discard outstanding deliveries from the closed one at both ends of the Fieldlink.

## Local identity

The Fieldlink recognizes returning Assets and gives each one a stable ID unique on that link. A radio might use a hardware address or an ID assigned by the base station.

For IP, configure the local ID at the Asset end. Twenty simulated rovers on one computer can use `rover-1` through `rover-20`. A rover keeps its local ID when its IP address or display name changes. Only the Gateway maps this ID to Core's Asset ID.

## Fieldlink SDK

The TypeScript SDK tests both ends of a Fieldlink and defines the information the Gateway and Fieldlink exchange for [registration, work and reports](gateway.md#how-a-rover-appears-in-atlas). The Gateway adds its own ID for Core. Local addresses stay on the link and in the Gateway.

| Direction | Complete information exchanged |
| --- | --- |
| Fieldlink to Gateway | Local ID, previous Run and Asset ID when known, contact verdict, name, fixed Asset description with limits, available Commands, actual queue and Task updates with their event times, applied settings, reports, Observations and files |
| Gateway to Fieldlink | Active Run, assigned Asset ID and last Observation thread number, wanted queue with Task IDs, Commands and inputs, outstanding cancellations and requested settings |

The Fieldlink declares [configuration options](cli.md#configuration) and [diagnostics](gateway.md#health-and-diagnostics) through the SDK. Adding a Fieldlink requires no changes to the Gateway, Core or Interface.

The Gateway does not automatically forward its full picture to Assets. How Assets discover peers, request wider data or subscribe to it remains open.

## One project per Fieldlink

Each Fieldlink is an independent package with both ends developed and tested together. Atlas keeps the bundled IP reference implementation in `fieldlinks/ip/` and plans `fieldlinks/lora/` and `fieldlinks/frlc/` later.

Third parties can build and distribute packages from their own repos. All Fieldlinks use the same SDK and load the same way.
