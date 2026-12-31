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
Atlas Interface and observer → HTTPS / WSS via Unix socket → Core
                                                            ↑
Scout and Mule → IP Fieldlink → North → dedicated relay ─────┘
```

- The **host** serves Playground and the built Interface on separate local origins. The [Interface](../interface/src/join.tsx) connects to its own HTTPS origin. Serve its static files there and relay Atlas requests and WebSocket upgrades through a private Unix socket to Core over TLS. Include that origin in Core’s `interfaces` at startup. A separate Interface-role observer watches Core through the unshaped path.
- In a **private Linux network namespace**, the supervisor starts an open Run with `startCore`, North’s foreground Gateway CLI and one process per active rover. Use a private directory for data, trust, certificates and rover files. Keep control traffic on pipes. Use Core’s `mapFetch` hook to carry provider requests to the host so the isolated network needs only loopback.
- For **Fieldlink** traffic, the supervisor gives each rover process a stable loopback source address through `ATLAS_IP_INTERFACE`. Configure replies to come from North’s listening address. Cut both directions by address, including discovery. To disconnect explicitly, pause discovery and close just that rover’s TCP connection. Keep its process alive so IP retains the offline reports. Shaping the shared Fieldlink port affects the group.
- **Gateway to Core** traffic uses a dedicated TCP relay per Gateway. Apply loss on that relay’s port. Applying it to Core’s listener would also disconnect the Interface and observer.

## Proposed modules

| Under `playground/` | Owns | Entry points |
| --- | --- | --- |
| `setup.ts` | Readable starting configuration and presets | `parseSetup(json) → Setup` |
| `session.ts` | Active setup, action receipts, sequence and trace | `open(setup) → Session` |
| `control.ts`, `client.ts` | One local HTTP service and one client shared by the web UI and Node | `attach(url, actor) → Playground` |
| `web/` | Selection, map and unsubmitted edits | `mount(client)` |
| `runtime/` | Child lifetime, private paths, bridges and CLI launch | `launch(setup) → Field`, `field.close()` |
| `network.ts` | Link profiles, kernel rules, temporary cuts and measured counters | `cut(link)`, `restore(link)`, `sample(link)` |
| `rover/` | Movement, received Work, actual queue, Task outcomes and reports | `receive(work)`, `step(input)` |
| `observer.ts` | Read-only view of the shared Atlas client | `watchPicture`, `watchStatus`, `trail` |

## Control contract

These are private Playground types for the first workflow. Reuse the [Protocol](../protocol/README.md) and [Fieldlink SDK](../gateway/sdk/index.ts) exports. Declare Gateway as a local package dependency. Keep test fixtures in the experiments.

```ts
import type { Position, TaskId, TaskUpdate, Execution, Contact } from "@atlas-field-systems/protocol"
import type { Assignment, Work } from "@atlas-field-systems/gateway/sdk"
import type { connect } from "@atlas-field-systems/client"

type Key = string // stable within a setup
type Link = { kind: "field", rover: Key } | { kind: "uplink", gateway: Key }
type Mode = "auto" | "manual"
type Rover = { key: Key, name: string, via: Key, route: [Position, ...Position[]], mode: Mode, staged: boolean }
type Gateway = { key: Key, name: string }
type Setup = { gateways: Gateway[], rovers: Rover[] }
type Target = { rover: Key, task: TaskId }
type Action =
  | { kind: "load", setup: Setup }
  | { kind: "addGateway", gateway: Gateway }
  | { kind: "addRover", rover: Rover }
  | { kind: "connect" | "disconnect", rover: Key }
  | { kind: "mode", rover: Key, mode: Mode }
  | { kind: "move", rover: Key, position: Position }
  | { kind: "confirm", rover: Key, order: TaskId[] }
  | ({ kind: "start" | "finish" } & Target)
  | ({ kind: "fail", reason: string } & Target)
  | { kind: "cut" | "restore", link: Link }

type Receipt = { id: number, actor: string, at: string } &
  ({ applied: true } | { applied: false, reason: string })

type Desk = Awaited<ReturnType<typeof connect>>
type AtRover = {
  key: Key, assignment?: Assignment, position: Position, enabled: boolean
  received?: Work, queue: TaskId[], latest: TaskUpdate[]
}
type Picture = Pick<ReturnType<Desk["picture"]>, "assets" | "gateways" | "tasks">
type Snapshot = {
  run: string, setup: Setup, rovers: AtRover[], cuts: Link[]
  core: { status: ReturnType<Desk["status"]>, picture: Picture }
}
type TraceItem =
  | { source: "control", action: Action, receipt: Receipt }
  | { source: "rover", key: Key, reportId: string, update?: TaskUpdate }
  | { source: "gateway", gateway: Key, reportId: string, receivedAt: string }
  | { source: "core", task: TaskId, state: Execution["state"] }
  | { source: "core", key: Key, contact: Contact["status"] }
type Entry = { seq: number, run: string, at: string, item: TraceItem }
type Frame = Snapshot & { cursor: number, recent: Entry[] }
interface Playground {
  watch(): AsyncIterable<Frame>
  act(run: string, action: Action): Promise<Receipt>
}
```

Bind the actor label once at attach. A single `GET /events` sends an initial frame and subsequent frames as server-sent events. Each carries current state and recent trace entries. Use the sequence for presentation order. Preserve source times for measurements. For two rovers, full frames keep browsers and scripts free of merge logic.

`POST /actions` takes the Run and one validated action. Each owner processes its inputs in order. The session dispatches an action and records its result when the owner responds. It never waits for Core to catch up before allowing Restore. Applied means the simulation did it. Observe the independent Core view to check delivery. An agent issuing actual operator Commands connects through the [Atlas client](../packages/atlas-client/README.md). Playground has no second path for operator work.

## One Task, two ways to drive it

1. Call the IP Asset export’s `join` once per active rover. The rover continuously reads `AssetEnd.work`. This also drives the IP end’s receipt handling and reconnection. Keep the requested order in the latest Work separate from the rover’s confirmed queue.
2. Process cancellations and pause immediately. Manual mode holds the other Task decisions while patrol and telemetry continue. Automatic mode calls the same rover transitions as manual controls.
3. Confirm the complete order shown to the caller. Reject a changed order, a different Run or a Task outside the selected rover’s received work. Start only the named Task at the head of the confirmed queue. Finish or fail only the running Task. Keep running work first across reorders.
4. On failure the rover sends a timestamped update with its reason and the revised queue. Keep its last outcome visible after it leaves the queue. IP and Gateway handle delivery and catch-up.

| Evidence | While disconnected |
| --- | --- |
| Rover | Show local Position and Task result immediately. `AssetEnd.report()` returns no receipt. |
| North | Show the last confirmed handoff. Standard Gateway logs supply receipt and forwarding times when Core replies. Fill in the earlier time on arrival. |
| Core | Show contact, last known execution, stale work and catch-up as observed. A packet drop alone proves nothing about missing reports. |

Match diagnostics by report ID and Tasks by Run and Task ID. The waiting count in the layout study was illustrative. Omit counts without a supported source.

## Session lifetime

Save by serializing the frame’s setup. The first point of each route is its start. The session stores accepted configuration edits. A live move changes only rover state. Keep setup keys and selected behavior. Exclude live Positions, transient cuts, Task history, assignments and secrets. Loading replaces the supervised environment, keeps the control endpoint and publishes a fresh frame. Staged rovers wait for Connect. Use each rover’s SDK Assignment to bind the setup key to this Run and Asset ID. On reassignment, discard work belonging to the old assignment. Never use display names or registration order for routing.

On replacement or shutdown, close the observer, stop rovers and Gateway, close Core and bridges, reap the supervisor and remove its private Run directory. Saved setups live outside it.

## Acceptance checks

| Action | Independent observations |
| --- | --- |
| Cut Scout’s link during T1 and fail T1 at Scout | North stays connected. Mule’s trail grows. Scout’s new Position and outcome stay local. |
| Repeat with North’s uplink cut | Both trails stall at Core. The Interface stays live. After recovery, North’s log dates receipt of the new Position to the outage. |
| Restore either link | Check the failed Task, empty queue, recovered fixes and cleared catch-up through the shared client and built Interface. |
| Load the same setup with reversed registration order | Scout changes from A1 to A2. The script targets the same setup key and Mule remains independent. |

The [probes](experiments/README.md#architecture-checks) verified individual boundaries. Run these checks with both the browser and the Node client once the application exists.

## Next phases

- Network controls own each directional profile. Include their values in exported setups. A cut overlays the active profile and restore removes only that overlay. Compute rates from counter differences over a named interval. Present **Configured**, **Measured** and **At Core** separately.
- Add sensors to Asset behavior and feed the existing routes through the same startup path. Use the shared client’s `heightAt`. Operators and Plugins join as separate Atlas clients. Use authenticated Runs for roles. Keep accelerated scenarios in Simulator.
