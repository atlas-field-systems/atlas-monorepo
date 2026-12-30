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

For example, the Gateway hands over the complete [delivery order](gateway.md#how-work-reaches-the-rover). IP sends it in full. A radio might send only changes and rebuild the complete queue at the Asset end.

In the other direction, the Asset sets its reporting rate. Its responsibility for delivery ends when its local Fieldlink accepts a report, even while disconnected. When contact returns, the Fieldlink forwards the newest reports first, fills earlier gaps and signals when it has caught up for each Asset. On receipt, the Gateway [takes over delivery to Core](gateway.md#when-the-connection-to-core-drops). The Asset's own log is separate from delivery storage.

Keep buffered reports with their original Run. A Core restart preserves the Run. Once the Gateway reports a new Run, discard outstanding deliveries from the closed one at both ends of the Fieldlink.

## Local identity

The Fieldlink recognizes returning Assets and gives each one a stable ID unique on that link. A radio might use a hardware address or an ID assigned by the base station.

### One file per IP rover

[Make one file](../README.md#prepare-a-rover) for each local ID, such as `rover-1` through `rover-20`. You can do this while the Gateway runs. The IP Fieldlink creates a random key, writes it with the ID to the rover file and adds the pair to the Gateway's private trust file. Copy only the rover file to that rover, keeping both files readable only by their owner.

For a rover to use North and South, give each Gateway a private copy of the same trust file. The rover uses its one file and stays with its current Gateway until contact is lost.

Gateways listen on every local IPv4 network. After checking its file, the rover asks on each network by multicast once a second. Both ends pick up network changes automatically and skip loopback unless a test selects it with `ATLAS_IP_INTERFACE`.

The rover tries replies one at a time on the network where each arrived. It stops looking when both ends prove they have the same key in a TLS handshake, before either sends Asset data. The rover checks a fingerprint of the ID and key for copy errors. During the handshake the Gateway uses this fingerprint to look up the key in its current trust file. The IP Fieldlink keeps addresses and keys out of Core.

A replacement file for the same ID takes effect on the next connection. It leaves the current connection alone. One live rover can use each local ID. The file keeps that ID across changes of address or display name. Only the Gateway maps it to Core's Asset ID.

If a rover drops during registration or its declaration is refused, the IP Fieldlink logs why and closes only that connection. A connected rover receives the reason too.

## When a rover goes out of range

Both ends of the IP Fieldlink send a heartbeat every second. Five seconds of silence in either direction means contact is lost. A reset also triggers discovery again. A returning rover keeps trying while the Gateway waits for its old connection to expire. Other rovers keep working.

The Asset end holds each report in memory until the Gateway acknowledges its sequence number. On return it sends the latest measurement of each kind, applied setting, queue and state of each Task before filling the gaps. It tells the Gateway when the last outstanding receipt arrives. Losing a receipt can cause a report to arrive twice. Restarting the rover program clears its buffer.

The IP Asset end keeps its last assignment in a private file beside the rover file, with `.assignment` added to the name. It sends that assignment at startup so a reboot preserves work on the same Gateway but a switch starts with an empty queue.

## Fieldlink SDK

A package exports a function that takes its own options and returns a [Fieldlink](../sdk/index.ts). Its `start` method receives the Gateway's registration, contact, availability and report callbacks. Registration returns the Run, Asset ID and last Observation thread number. If Core is unavailable, the Gateway can reuse a returning rover’s assignment. For a new rover it returns no assignment yet, so the IP Fieldlink tries again. A rejected declaration still stops the rover and gives a reason. The Asset end exposes that assignment and a stream of work. The Fieldlink tells the Gateway when an Asset has a backlog and when it clears. The Gateway’s report callback finishes once the report is safely on disk. The report callback accepts measurements, files, confirmed queues and Task updates. Report availability changes separately. The Gateway calls `send` with the complete queue, cancellations and requested settings on each change and each connection. On return, the Gateway sends the new available Commands to Core and keeps the original description.

On a new connection the rover includes its previous assignment if it has one. When a Run changes, the Gateway calls `reset()` so the Fieldlink gets fresh declarations and discards pending deliveries from the closed Run.

### Check both ends

Run `node --test test/fieldlink.test.js` from the built Gateway folder to check IP without starting Core or a Gateway. The [shared check](../sdk/check.ts) takes the Fieldlink module, its local options, a function that connects its Asset end and sample setting edits. It supplies a declaration and exercises the real transport through registration, work, cancellation, reports, disconnection, recovery and a change of Run. Each wait names the missing event and times out after six seconds.

### Sightings and files

Declare `observation` in the rover’s reports. Use `link.nextThread()` for a new sighting thread and keep its number for later sightings of the same thing. The rover counts above its own highest number and the registration reply, which includes sightings still waiting at the Gateway. Thread numbers start fresh each Run.

```ts
const thread = link.nextThread();
link.report({ reportId, measurement: { ...sighting, sourceId: link.assignment.assetId, thread } });
link.report({ reportId: fileId, upload: { name: "flight.bin", note: "Survey flight", bytes } });
```

Supply file content as a `Uint8Array`. The IP link sends one chunk per round trip (64 KiB by default) so Positions and heartbeats can pass between chunks. A broken transfer starts over. The rover keeps the file until the Gateway has saved it on disk. The Gateway uploads it for that Asset separately from live reports.

### Local measurements

The IP Asset end can convert a local fix with `fromLocalFix`. Supply the base elevation in metres above sea level (EGM96). A reading 250 cm above a 120 m base becomes 122.5 m in Core. The rover needs no Atlas version.

The TypeScript SDK defines the information the Gateway and Fieldlink exchange for [registration, work and reports](gateway.md#how-a-rover-appears-in-atlas). Core identifies the Gateway by its connection. Local addresses stay on the link and in the Gateway.

| Direction | Complete information exchanged |
| --- | --- |
| Fieldlink to Gateway | Local ID, previous Run and Asset ID when known, contact verdict, name, fixed Asset description with limits, available Commands, actual queue and Task updates with their event times, applied settings, reports, Observations and files |
| Gateway to Fieldlink | Active Run, assigned Asset ID and last Observation thread number, delivery order with Task IDs, Commands and inputs, outstanding cancellations and requested settings |

A Fieldlink reports health changes through `health`. The Gateway can `stop` and `start` the Fieldlink without closing its own Core connection.

The Fieldlink declares [configuration options](cli.md#configuration) and [diagnostics](gateway.md#health-and-diagnostics) through the SDK. Adding a Fieldlink requires no changes to the Gateway, Core or Interface.

The Gateway does not automatically forward its full picture to Assets. How Assets discover peers, request wider data or subscribe to it remains open.

## One project per Fieldlink

Each Fieldlink is an independent package with both ends developed and tested together. Atlas keeps the bundled IP reference implementation in `fieldlinks/ip/` and plans `fieldlinks/lora/` and `fieldlinks/frlc/` later.

Third parties can build and distribute packages from their own repos. The bundled IP Fieldlink and installed packages use the same SDK.

## Write a Fieldlink

[Copy the Cable package](../../examples/fieldlink-cable/). It connects one rover to one Gateway through a Unix socket in a private directory on the same computer. Each end uses Node alone. From the repository root after the [build](cli.md#pack-the-command), try the copy with the actual SDK check.

```sh
example=$(mktemp -d)
cp -R examples/fieldlink-cable "$example/cable"
node "$example/cable/check.js" "$PWD/gateway/dist/sdk/check.js"
npm pack "$example/cable" --pack-destination "$example"
atlas-gateway fieldlink install "$example/fieldlink-cable-1.0.0.tgz"
```

Start with [index.js](../../examples/fieldlink-cable/index.js). Keep the exports and replace the transport.

1. Export a unique `type` and an `options` array. Each option has a flag name and prompt label. Mark paths with `path: true` so setup saves an absolute path.
2. The default function takes those options and returns the [Gateway end](../sdk/index.ts). Start the connection in `start`, report health changes, and close connections on `reset` so Assets register again. Release the listener and timers on `stop`. Only put remotely editable values in `settings`. Validate edits before changing the value.
3. Connect the Asset end with a declaration. Pass the local ID and previous assignment on registration. Retry when no assignment is ready. Deliver the entire work order to the Asset. Keep each report until the Gateway has saved it, replay the latest values first, keep ties in source order, and clear catch-up once the receipts arrive.
4. In [check.js](../../examples/fieldlink-cable/check.js), supply your module, local options and a function that joins the Asset. Use its abort signal to end retries when the check finishes. For each setting, give a valid change and an invalid value. The author knows the allowed range.

To drive the example, use an open Core with its address in `CORE_URL` and local CA in `CA_FILE`. Give this instance its own private directory.

```sh
mkdir -m 700 "$example/socket"
atlas-gateway setup --name Bench --core "$CORE_URL" --ca "$CA_FILE" --open --fieldlink cable --cable "$example/socket"
atlas-gateway start Bench
node "$example/cable/rover.js" "$example/socket"
```

The [example rover](../../examples/fieldlink-cable/rover.js) reports its starting Position and accepts a move-to Task. An Admin can change how often Cable checks the socket. Moving the socket directory away and back simulates unplugging and reconnecting it. Stop the rover with Ctrl+C and run `atlas-gateway stop Bench`. Keep the socket directory for the next start.
