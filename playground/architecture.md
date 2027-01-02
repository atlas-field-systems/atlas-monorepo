# Playground architecture

One host session serves browsers and scripts. Each rover decides what it did. Core decides what Atlas knows. The session shows both, even when they disagree.

The [two-rover workflow](README.md#first-five-minutes) is the first acceptance check. While Scout is out of contact, an agent can move it and fail T1. A human should see the failure in Playground and the previous Position and stale Task in Atlas Interface.

[Design comparison and verification](comparison.md)

## Two ways to split the work

| | Host session with a field supervisor | Controller inside the isolated network |
| --- | --- | --- |
| Public surface | One long-lived client with `watch()` and `act(run, action)` | `launch(setup) → { endpoint, stop }` then each isolated controller serves its own session |
| Fresh setup | The host replaces its field processes. The browser and agent keep listening. | Replacing the controller ends its feed. Clients must find the new endpoint and subscribe again. |
| Boundary | The host sequences actions. The supervisor owns processes and network rules. | The launcher only forwards sockets. All session decisions run beside Core. |

Choose the **host session**. Loading a setup is part of normal exploration. Keeping one host lets the same window and script follow the replacement Run. The isolated processes still own the behavior that needs to survive a link cut.

## Where the connections go

```text
Browser and Node client → host session → private control pipe → field supervisor
Atlas Interface → HTTPS / WSS via Unix socket → Core ← observer
                                                ↑
Scout and Mule → IP Fieldlink → North → relay ─────┘
```

- The **host** serves Playground and the built Interface on separate local origins. The [Interface](../interface/src/join.tsx) connects to its own HTTPS origin. Serve its static files there and relay Atlas requests and WebSocket upgrades through a private Unix socket to Core over TLS. Include that origin in Core’s `interfaces` at startup. A separate Interface-role observer watches Core through the unshaped path.
- In a **private Linux network namespace**, the supervisor starts an open Run with `startCore`, North’s foreground Gateway CLI and one process per active rover. Use a private directory for data, trust, certificates and rover files. Keep control traffic on pipes. Use Core’s `mapFetch` hook to carry provider requests to the host so the isolated network needs only loopback.
- For **Fieldlink** traffic, the supervisor gives each rover process a stable loopback source address through `ATLAS_IP_INTERFACE`. Configure replies to come from North’s listening address. Cut both directions by address, including discovery. To disconnect explicitly, pause discovery and close just that rover’s TCP connection. Keep its process alive so IP retains the offline reports.
- **Gateway to Core** traffic uses a dedicated TCP relay per Gateway. Apply loss on that relay’s port. Applying it to Core’s listener would also disconnect the Interface and observer.

## Control contract

[model.ts](../packages/atlas-simulation/model.ts) defines the setup, actions, frames and trace. [setup.ts](setup.ts) validates incoming JSON. The [host](session.ts) accepts one action at a time so it can reject an old Run before dispatch. The [supervisor](../packages/atlas-simulation/runtime/supervisor.ts) owns the live roster and connections. It sends state changes and receipts to the host, which updates the saved setup after an action succeeds. Its shared client connects directly to Core. The [bridge](../packages/atlas-simulation/runtime/bridge.ts) forwards the built Interface's requests through a private socket.

Bind the actor label once at attach. A single `GET /events` sends an initial frame and subsequent frames as server-sent events. Each carries current state and recent trace entries. Use the sequence for presentation order. Preserve source times for measurements. For two rovers, full frames keep browsers and scripts free of merge logic.

`POST /actions` takes the Run and one validated action. Each owner processes its inputs in order. The session dispatches an action and records its result when the owner responds. It never waits for Core to catch up before allowing Restore. Applied means the simulation did it. Observe the independent Core view to check delivery. An agent issuing actual operator Commands connects through the [Atlas client](../packages/atlas-client/README.md). The optional Patrol Plugin opens its own shared client connection. Core checks its command permission on every Return home request.

## One Task, two ways to drive it

1. Call the IP Asset export’s `join` once per active rover. The rover continuously reads `AssetEnd.work`. This also drives the IP end’s receipt handling and reconnection. Keep the requested order in the latest Work separate from the rover’s confirmed queue.
2. Process cancellations and pause immediately. Manual mode waits for confirmation and Start. A running Task takes priority over patrol in both modes. At the destination, Manual holds position until the operator finishes or fails the Task. Automatic mode calls the same rover transitions as manual controls.
3. Confirm the complete order shown to the caller. Reject a changed order, a different Run or a Task outside the selected rover’s received work. Start only the named Task at the head of the confirmed queue. Finish or fail only the running Task. Keep running work first across reorders.
4. On failure the rover sends a timestamped update with its reason and the revised queue. Keep its last outcome visible after it leaves the queue. IP and Gateway handle delivery and catch-up.

| Evidence | While disconnected |
| --- | --- |
| Rover | Show local Position and Task result immediately. `AssetEnd.report()` returns no receipt. |
| North | Show the last confirmed handoff. Standard Gateway logs supply receipt and forwarding times when Core replies. Fill in the earlier time on arrival. |
| Core | Show contact, last known execution, stale work and catch-up as observed. A packet drop alone proves nothing about missing reports. |

Match a Gateway receipt to its Fieldlink by Asset ID and to the original report by report ID. Match Tasks by Run and Task ID. A rover awaiting reassignment keeps its local readings and controls. Its old Tasks stay out of the new Run.

## Session lifetime

Save by serializing the frame’s setup. The first point of each route is its start. The host applies a setup change once the corresponding action succeeds. A live move changes only rover state. Keep setup keys and selected behavior. Exclude live Positions, transient cuts, Task history, assignments and secrets. Loading replaces the supervised environment, keeps the control endpoint and publishes a fresh frame. Staged rovers wait for Connect. Use each rover’s SDK Assignment to bind the setup key to this Run and Asset ID. On reassignment, discard work belonging to the old assignment. Never use display names or registration order for routing.

On replacement or shutdown, close the observer, stop rovers and Gateway, close Core and bridges, reap the supervisor and remove its private Run directory. Saved setups live outside it.

See the [two-screen scenarios](test/README.md#coverage-matrix), [live client](test/live.test.ts) and [network checks](test/network.test.ts).
