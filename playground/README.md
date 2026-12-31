# Atlas Playground

Playground gives a developer the other side of an Atlas operation. Open Atlas Interface on one screen and Playground on the other. Change the world while work is in progress. Watch how Atlas responds, then decide what to try next.

## Approved design

See the [architecture](architecture.md) for module ownership, control types and the two outage checks.

- Open **Network** with **Two rovers** moving through one Gateway. Keep **Empty** one choice away.
- Run real Core, Gateway and IP Fieldlink software. Simulate the Assets and the conditions on each connection.
- Start with presets. Expand **Advanced settings** to inspect and tune the values behind a preset.
- Give the web UI and agents one control API for the same live session.

The [layout study](review.html) shows the selected Network design as option A. Its scenes are fixed. The [experiments](experiments/README.md) run actual Atlas components separately.

## First five minutes

1. Start **Two rovers**. Core, North, Scout and Mule come up locally. Both rovers patrol. Open the Interface.
2. Select Scout and switch **Task responses** to **Manual**. Send **Return home** in the Interface. Playground shows the work when Scout receives it. Confirm the queue and start the Task separately.
3. Cut Scout’s Fieldlink. Move Scout and fail the Task with “Wheel stuck”. Mule keeps moving. Follow T1 to see what each participant knows.
4. Restore the link. Watch the failure reach Core, the queue empty and the trail fill in. Repeat with North’s connection to Core cut instead. Both rovers now lose contact with Core.
5. Save the setup. Load it into a fresh local Run and let an agent drive the same controls.

The important moment is step 3. **Scout has failed. North has yet to receive the failure. Core still shows a running Task.** All three are true. Playground keeps them visible together.

## Interaction model

In **Network**, select a node to control it or a line to edit that connection. The diagram shows who shares a Gateway. Keep the selected link, measured traffic and events visible together. The map is for placing Assets, routes and sightings.

| Select | Quick action | More control |
| --- | --- | --- |
| Asset | Add from a preset, place, move, disconnect | Stage before connecting, choose declarations and limits, change available Commands, route and reporting cadence |
| Task at the Asset | Auto or manual response | Hold confirmation, start, finish, fail with a reason, or override just the next response |
| Gateway | Start or stop a real instance | Choose its Fieldlink and group its Assets. Edit supported settings through Atlas |
| Connection | Clear, slow, cut, restore | Direction, delay, jitter, loss, shared rate limit and timed interruptions |
| Person | Join, send work, leave | Separate devices or authenticated accounts and roles |
| Sensor or Plugin | Add a sighting or start a feed | Update the same sighting, vary uncertainty, stop reporting or respond to a Job |

**Add now** starts discovery immediately. **Stage** creates an Asset visible only in Playground until connected. The real Gateway registers it. During a Run, availability can change. A different declaration needs a new Asset identity or a fresh Run.

**Cut** silently blocks traffic. **Disconnect** closes a participant's connection. Use Cut to test timeouts and Disconnect to test an explicit departure. Restore returns to the previous profile. Slow expands to editable numbers with units. Editing one value keeps the others. Label a shared limit with the affected Assets before applying it.

**Save setup** stores named participants, relationships, starting positions, behavior and link profiles in a readable file. Loading resolves those names to newly assigned Atlas IDs. Keep credentials, Run history and pending Tasks out of it. Exact replay and accelerated mission time belong to [Simulator](../simulator/docs/simulator.md).

## Ownership

| Owner | Responsibility |
| --- | --- |
| Playground session | Launch and stop its private environment, store the setup, accept actions, publish events and own simulated participants |
| Simulated Asset | Movement, sensors and Task responses through the real Asset end of the IP Fieldlink |
| Real Fieldlink and Gateway | Discovery, contact, delivery, buffering, reconnection and registration |
| Playground network controls | Apply conditions to traffic in an isolated Linux network. Use a private address per Asset for individual cuts and the Fieldlink port for a shared limit. Keep the control channel and observer outside the affected traffic |
| Core | Normal validation, permissions, shared state and history |
| Interface or another client | Connect to the same Core through the existing Atlas API. No Playground dependency |

Use a local open Run for quick starts. Run the stack in its own network namespace. Forward the local Interface connection over an unshaped path to Core on loopback. The [browser probe](experiments/README.md#architecture-checks) verified this path with test certificates. Each additional operator gets a distinct Interface connection. Use a separate authenticated setup when exercising roles because every open Run Interface has Admin access. Plugins and operators use the [shared client](../packages/atlas-client/README.md). A human still operates the actual Interface.

**One control surface for browsers and agents.** A local Node process owns the session. The web UI and a scriptable client submit the same actions and read the same snapshot and event stream. An agent can join an existing session, find Scout by setup ID, wait for work at Scout, cut its link, move it, fail T1 and wait for Core to observe the result after restoration. No browser clicks are required to drive Playground.

Record who requested each change, which target it affected, when it took effect and which observations followed. An action receipt means the simulation applied the instruction. An independent Core client confirms what Atlas has received. Track Tasks by Run and Task ID, and correlate report logs by report ID. Keep scripted participants visible in the session.

### What to show for a link

- **Configured** shows the selected direction, sharing group and active parameters.
- **Measured** shows bytes per second by direction, packet drops over a named interval and last receipt. Show the time to each observed handoff separately from round-trip time.
- **At Core** shows the actual contact, last accepted report, catch-up state and Task status from the shared client.

Count a report as waiting at Scout only with evidence from its sender and receipt state. Show the last confirmed handoff when the exact queue is unavailable. The experiments inspected test-only wire logs and storage. Shipping counters need a supported source. Do not ship test hooks or read another application's private storage.

## Implementation order

1. **Prove the two-screen loop.** One command starts a private Run, a real Gateway, two simulated rovers, the control UI and a link to Atlas Interface. Support automatic movement, manual Task responses, both cuts, restore, a shared event trace and save/load. Pass the five steps above from both a browser and a script. Verify the second rover isolates the cause.
2. **Expose measured link controls.** Add directional profiles, shared limits and packet counters. Repeat the [measured checks](experiments/README.md) with controls applied live. Keep the Core observer unaffected. Use explicit profiles until real traces support labels like satellite or radio.
3. **Expand the participants.** Add the existing fleet, people, sensors and feeds, then Job responses. Verify late joining, permissions and shared sightings through the existing client and Interface.

Keep the existing Interface development launcher working during extraction. Move reusable fleet behavior and route data behind Playground's own startup path. Replace the fleet's current private terrain lookup with Core's public terrain service. No changes to production API or Protocol are proposed.
