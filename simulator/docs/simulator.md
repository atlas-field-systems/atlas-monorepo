# Atlas Simulator

Simulator runs whole missions in a world as close to real life as we can make repeatable. The same mission plays out the same way every time. Atlas fails if it stops working, loses data, shows operators something false or makes an Asset do the wrong thing. A mission can add its own checks. Atlas can pass even if the drones never find the vehicle.

[Playground](../../playground/README.md) is for exploring by hand. Simulator is for automated tests that run several parts of Atlas together. Real mission logs will help us improve the models over time.

## Agreed design

One TypeScript application runs a scenario from start to finish. Core, the Gateway and the Interface run as separate systems. The operator is always automated.

A TypeScript scenario defines the starting world, timed events, operator instructions and when to stop. For example, a vehicle enters a valley at minute two. The operator sends two drones to search the valley. The scenario ends after both return or 30 simulated minutes pass. Reusing the seed repeats the scenario’s events and sensor variation.

### Who does what

- **Run manager** sets up each run in isolated containers with their own network and storage. Several runs can share one machine at the same time. At scenario end the manager explicitly [ends the Atlas Run](../../core/docs/core.md#between-runs) before export. After export, it stops the systems and removes the environment.
- **Clock** keeps all participating systems on the same mission time. It runs as fast as they can keep up, up to an optional speed limit.
- **World** tracks what exists and where, using real geography and terrain. Scripted events happen independently of the operator.
- **Simulated Assets** own their Task queues and decide how to move, sense and report. Like physical Assets, they declare [Protocol capabilities and limits](../../protocol/README.md#asset-description) once per Run through the same Fieldlink and Gateway. They can change Command availability as the scenario unfolds.
- **Automated operator** follows the same instructions either through the browser Interface or through the [shared client](../../packages/atlas-client/README.md) connected to Core. Direct runs skip the Interface. Both use the real Gateway.
- **Recorder** keeps a ground-truth log of what happened in the world, separate from what Atlas observed.
- **Checks** compare the ground-truth log with what Atlas did and decide whether Atlas passed. The same checks run on every mission, along with any the scenario adds.

Start with simple movement rules per Asset type. Simulated cameras report detections as [Observations](../../protocol/README.md#observation) without rendering images. Range, direction and terrain determine visibility. Sensors are accurate by default, with configurable errors and missed detections.

### Starting a Run

The run manager automatically starts a normal, authenticated Core Run for each scenario. An [open Run](../../core/docs/api.md#run) listens only on loopback, so a Gateway in another container cannot reach it.

The manager configures Core to listen on the scenario's private network and prepares certificates and accounts. For setup, it signs in as an Admin through the shared client and requests a separate [API key](../../core/docs/core.md#api-keys) for each Gateway. It gives each Gateway its key, Core's address and the public CA file. The automated operator signs in through the Interface or directly with Core.

For the [IP Fieldlink](../../gateway/docs/fieldlinks.md#local-identity), the Simulator supplies a distinct, stable local ID for each Asset on a Gateway.

### Mission time

Speeding up a run should only change how long you wait. At 10× speed, a 10-minute mission takes one real minute. The vehicle still enters the valley at mission minute two, 12 real seconds after the start.

If any system falls behind, the clock waits for everyone to finish what’s due at that moment, including any immediate responses. The run can take longer than a minute. Deliberate delays still take mission time. If the operator takes 10 seconds to react to a detection, the drones keep moving for those 10 mission seconds.

### What should match a real-time run

Use accelerated runs by default, including on every PR. Occasionally repeat a run in real time with the same scenario, seed and software versions. The following should match at both speeds.

- Where Assets move and when world events, detections and timeouts happen
- What Atlas shows the operator, such as which Assets have lost contact and, once Core supports fusion, whether it recognizes two sightings as one vehicle
- What the operator and Assets do, when they do it and how the mission ends

Two simultaneous reports can arrive in either order as long as it makes no difference to what anyone sees or does, or when.

Real-time runs should also flag when Atlas falls behind, even if waiting lets the mission results match.

### What survives a run

Each run leaves one folder containing

- The scenario, seed, software versions and whether Atlas passed, with the reason for any failure
- The ground-truth log, operator actions and mission artifacts
- Logs from Core, the Gateway and each Asset
- Interface logs and screenshots when the operator used the browser

A required button that the operator cannot click is a failure. An old Position marked stale during an outage is not.

## How Core keeps mission time

[Core uses real time in the field](../../core/docs/systems.md#clocks). Accelerated runs need Core, the Gateway and the Interface to share the Simulator's clock for mission timestamps and timers. For example, Core's [five-second contact timeout](../../core/docs/api.md#contact) must count five mission seconds. The Simulator also needs a way to tell when Core has caught up before advancing time.

## Open questions

- How should the systems share time and signal that they have caught up?
- How late or inexact can the picture be before it counts as false? Once Core supports fusion, this includes Tracks.
