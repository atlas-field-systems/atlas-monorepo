# Atlas blueprint

Atlas connects one Core, any number of Gateways and any number of browser Interfaces over IP. Core can run alone. Each operation is a [Run](api.md#run), which lasts until an Admin ends it.

## How they connect

```text
Asset ↔ Fieldlink ↔ Gateway ↔ Core ↔ Interface
                              ↕
                            Plugin
```

All shared information goes through Core. A Gateway can serve many Assets. Gateways and Interfaces communicate through Core, even when they share a machine.

### A rover's first Run

The [software rover](../../gateway/README.md#repeat-the-route-and-send-work) can drive this route with a shared client acting for the operator. The browser steps below describe the Interface design.

1. A software rover follows a preset route and reports Positions. Its Gateway registers it with Core and relays the reports.
2. Core records each accepted change. Every connected Interface and Gateway sees the rover move.
3. An operator opens a browser five minutes later. The live picture arrives immediately. Selecting the rover requests its earlier Positions from Core. Inspecting a point on the trail leaves the entire map live.
4. When the operator sends work, every client sees the Task. Only the Gateway that registered the rover delivers it. The operator can compare what was requested with what the rover confirmed.
5. An Admin ends the Run, which closes the log. The next Run starts fresh. Logs and uploaded files remain on Core for debugging.

Steps 1 through 3 are the first milestone. They need no hardware or Simulator. See the [build plan](build.md) for the earlier Core-only check.

## The systems

| System | Owns | Boundary |
| --- | --- | --- |
| [Core](core.md) | The authoritative picture, Run history, access rules, requested work, map data and Observation regions | Accepts requests and records outcomes. A request alone never proves work started. |
| [Gateway](gateway.md) | Its subnetwork, Asset discovery through its Fieldlink, registration, delivery, health and configuration | Sees the whole operation. Only acts for Assets registered through it. |
| [Interface](interface.md) | The operator's map, workspace, controls and notifications | Sends requests to Core and displays confirmed changes. |
| Fieldlink | Communication between a Gateway and its Assets | Chooses the encoding and delivery method for its network or radio. |
| [Plugin](plugins.md) | Its data feeds, analysis and Plugin Jobs | Runs beside Core and uses the same API as other clients. |

## One API for the IP network

- **[Atlas Protocol](../../protocol/README.md).** Commands, Reports and Settings mean the same thing everywhere. Core decides how accepted reports and requests affect the [shared picture](core.md#shared-picture).
- **[Atlas API](api.md).** Gateways, Interfaces and Plugins each receive the whole picture their role permits, followed by the records Core changes. Core checks permissions on every request. Gateway views exclude operator identities and administrative data.
- **[Client library](api.md#client-library).** Each program reads its local copy, watches the records it cares about and sends requests. The library handles the connection and keeps the copy current.
- **Fieldlink.** The Fieldlink preserves those meanings over its own transport. Even over Wi-Fi an Asset only needs to communicate with its Fieldlink.

Core serves history, file contents, terrain, map tiles and detailed Plugin Job results on demand. A new client can join without first downloading the Run log or every file.

### Scope

Atlas defines what a supported capability does. Asset software owns execution. For example, a future **Point here** Command would take geographic coordinates. The Gateway would relay the target and the camera would calculate its own rotation angles.

Device-specific adapters belong in Asset software and are outside this build. Peer discovery by Assets and their requests or subscriptions for wider Atlas data remain open.

[Plugins](plugins.md) can supply Observations and accept Plugin Jobs. A replaceable fusion module inside Core will turn Observations into [Tracks](core.md#tracks). The [Simulator](../../simulator/README.md) uses the same Fieldlinks for simulated Assets. Its automated operator uses the Interface or the Atlas client library directly.

## Command-line tools

Each system owns local installation, setup, logs and manual updates. The three CLIs support human-readable and JSON output. Install them individually with `npm install -g`. Node is the prerequisite. The Core CLI can install Docker on Debian and Ubuntu. Core and each installed Plugin run in separate containers on the Core machine.

| Local tool | Responsibilities |
| --- | --- |
| Core CLI | Start and stop Core, enable startup at boot, end a Run, start a local open Run, configure Core and certificates, set up or recover Admin access and manage [Plugin installations](plugins.md#running). |
| Gateway CLI | Install Fieldlinks, choose one Fieldlink per saved Gateway during setup, configure the connection to Core and start or stop local Gateways. |
| Interface CLI | Start and stop the local browser app and guide devices through certificate trust. |

Operators and agents use the same Interface for live actions. Agents can read logs during a Run. CLIs have no operator connections or remote management sessions.

Update each system explicitly. There are no background update checks, automatic downloads of releases or automatic restarts for updates. Before updating Core or switching between open and authenticated modes, an Admin selects [End Run and stop](core.md#between-runs) in the Core CLI. Gateways, Interfaces and Plugins must match Core's [API version](api.md#version-check). On a mismatch, identify the component to update.

## Certificates

Certificates should never need the owner's attention.

- During setup, the Core CLI makes one local certificate authority (CA), valid for 10 years, and signs one certificate for the machine with it.
- The certificate covers the machine's host name, `localhost`, its current network addresses and Core's container name.
- Core always serves with it, hosted or local. The local Interface uses the same certificate, taken from the Core CLI.
- When Core starts, the Core CLI remakes the certificate if the machine's addresses changed or it is close to expiry. A Core CLI command also remakes it. Devices trust the CA, not the certificate, so nothing needs trusting again.
- The Interface CLI guides each browser device through trusting the CA once. A local HTTP address and QR code serve only the CA file. Install it, then open the Interface over HTTPS.
- Supply the public CA file during Gateway setup. Each saved instance keeps a private copy. Plugins get the file from the Core CLI.
- For hosted use, the owner points the Cloudflare Tunnel at Core. Browsers and hosted Gateways see Cloudflare's certificate and need no CA.

## Clocks

Core uses real time for field timestamps and timers. Machines synchronize their clocks with NTP or, on Assets, GPS. Atlas compares those times without correcting them.

The [Simulator design](../../simulator/docs/simulator.md#mission-time) calls for accelerated runs by default. All participants will share mission time, including for contact timeouts. The clock waits for everyone to finish the work due at each moment so changing speed preserves what happens and when.

## Logs

Each system writes its own timestamped diagnostic log in UTC to the millisecond. Use one ID per report across logs. For a Position, an agent can compare when the rover measured it, the Gateway received and forwarded it, Core accepted it and the Interface received and displayed it. This distinguishes a delayed measurement from a delay drawing the map.

Report IDs serve only to match log entries. They never determine acceptance, ordering, deduplication or historical state. The [Run log](core.md#run-log) records shared changes. Diagnostics explain what each system knew and when, both in the field and in tests.

## Repository layout

| Component | Responsibility |
| --- | --- |
| [Atlas Protocol](../../protocol/README.md) | Shared Asset meanings, behavior, units and limits |
| [Atlas Core](../README.md) | Core, its CLI, Atlas API and this system design |
| [Atlas client](../../packages/atlas-client/README.md) | Shared browser and Node client library |
| [Atlas Gateway](../../gateway/README.md) | Gateway, its CLI, the software rover, the Fieldlink SDK and the Fieldlinks maintained by Atlas |
| [Atlas Interface](../../interface/README.md) | Operator workspace and the local Interface CLI |
| [Atlas Simulator](../../simulator/README.md) | Repeatable missions that test several parts of Atlas together |

Keep each system in its own folder. Use the shared client to reach Core and avoid imports from another application’s internals. When the Atlas API changes, check its clients before releasing compatible versions.
