# Atlas Simulator architecture proposal

**Share the simulated Assets, network controls and process launcher.** Playground keeps its interactive session. Simulator runs tests and explains failures. Scout can run alone. The [requirements](simulator.md) define what each must support.

Driving Playground through its existing client would save startup work. But a slow reader can skip frames, and the [session](../../playground/session.ts) keeps only the last 100 events. An intermediate error could disappear before a check sees it. Both tools should consume events directly from the same field processes.

## Who owns what

Give one private package, `packages/atlas-simulation`, two entry points.

| Entry point | Responsibility | Used by |
| --- | --- | --- |
| `asset` | Declarations, movement, sensing, received work, confirmed queue and outcomes for one device | Standalone Scout and each managed Asset process |
| `field` | Start and stop participants, control links and publish events | Playground and Simulator |

Extract [Asset behavior](../../packages/atlas-simulation/rover/behavior.ts) and [device declarations](../../packages/atlas-simulation/rover/devices.ts). Automatic and manual control use the same Task transitions. A device can also wait for explicit actions between readings, as the [integration tests](../devices.js) need. Atlas clocks always keep running.

The Asset process joins through the public IP Fieldlink, reads [AssetEnd.work](../../gateway/sdk/index.ts) continuously and records complete Reports before sending them. The Fieldlink owns offline buffering. Gateway owns registration and delivery. Core owns shared state. Operators and Plugins use the [shared client](../../packages/atlas-client/README.md). Browser scenarios drive the built Interface in Chrome.

### Standalone Scout

Build the Gateway SDK and IP end first. Then bundle the shared Asset with the public IP end as a separate build step. Keep the [existing output](../../gateway/cli/package.ts) and command, `node atlas-rover.mjs --name Scout --file scout.rover`. The copied bundle needs neither the launcher nor Linux network tools.

Preserve [Scout's behavior](../../gateway/rover/index.ts) through configuration. Scout reports four route points then stops patrolling, drives Tasks in two steps, refuses altitude and holds after switching Gateways until new work arrives. Keep its JSON log events. Playground retains its repeating patrols.

## Running a scenario

Extract the [supervisor](../../packages/atlas-simulation/runtime/supervisor.ts) and [network controls](../../packages/atlas-simulation/network.ts) behind a small interface. Playground owns setup changes and its latest frame. Simulator owns a fresh setup per scenario, operators, browser actions, checks and evidence.

The setup names each participant, its connections and the Run mode. Start only the named participants. Keep their private storage across requested restarts. Each field event identifies its source and time, with the original work, report, state change or control result.

```ts
type Control =
  | { kind: "asset"; key: Key; action: AssetAction }
  | { kind: "profile"; profile: Profile }
  | { kind: "cut" | "restore"; link: Link }
  | { kind: "disconnect" | "connect"; asset: Key }
  | { kind: "hold" | "release" | "drop" | "reconnect"; screen: Key }
  | { kind: "stop" | "start"; participant: Key }

type Field = {
  endpoint(key: Key): string
  act(control: Control): Promise<void>
  close(): Promise<void>
}

declare function launchField(setup: Setup, record: (event: FieldEvent) => void): Promise<Field>
```

Use a private Linux network namespace for the fleet. Shape each Asset by address and each Gateway uplink by relay port. A cut silently drops traffic. Disconnect closes the Asset link and suspends discovery. Give each screen its own [connection to Core](../lab.js) through the [bridge](../../packages/atlas-simulation/runtime/bridge.ts) so a test can delay or drop one screen's traffic. Control pipes remain available during outages. A completed control confirms the local action only.

### First scenario

1. Send Move through Chrome. Have Scout confirm the queue and start the Task manually. Wait until the screen shows it running.
2. Cut Scout's Fieldlink. Wait for Lost, then move Scout twice and fail the Task locally with “Wheel stuck”. Verify the screen still shows the last known Position and running Task with lost contact.
3. Restore the link and keep sending Positions. Check both offline fixes appear in history, the live marker never moves back to an older fix, and the screen shows the failure reason and empty queue.

## Continuous checks

Subscribe before startup. Combine field events, operator requests, Gateway logs, Core diagnostics, client updates and browser observations in an append-only timeline. Keep source times and capture order. Match work by Run, assignment and Task. Use report IDs only to trace handoffs.

- **Correctness.** Check permissions, declarations, limits and actual delivery. Fail on a confirmed contradiction even if it later clears. Evidence can arrive out of order, so keep unmatched events pending. Read controls, map and messages on screen as well as checking underlying records.
- **Convergence.** At recovery, mark the reports already owed for each Asset. Check that set against delivery records, history and each participant's permitted live view while new traffic continues. Apply [Fieldlink rules](../../gateway/docs/fieldlinks.md) to determine which deliveries survive a restart, reassignment or Run change. Fail if required evidence is still missing at the scenario deadline and name the last confirmed handoff.
- **Timeliness.** Measure delays at each observed handoff during healthy contact. Keep these measurements separate from scenario deadlines until baselines support performance thresholds.

## CI and replay

Keep fixed scenarios as ordinary tests. Randomized runs use the same actions and checks. Record the seed and each choice before dispatch. Wait for observed conditions such as queue confirmation. On replay, bind names like Scout and its first Move to the new Run's IDs.

Save evidence before teardown, separately for every attempt. Include expected and actual results, timeline, participant logs, screenshots, revision, versions, setup and recorded inputs. Exclude credentials. Print one command such as `npm run simulator -- --replay failure/plan.json` for the recorded checkout. Timing and outcomes can vary.

### Pull requests

Start the five fixed test groups, one randomized job and any required replays in parallel. After setup, give fresh randomized scenarios **five minutes** including recovery and evidence collection. Start another scenario only if there is time to finish it.

The longest job in [one successful Atlas run](https://github.com/atlas-field-systems/atlas-monorepo/actions/runs/53041144949) took about eight minutes. Five minutes leaves room for setup. Track actual time to the last required result, including queueing. If fresh random tests regularly extend the wait, move longer cases to the overnight run.

A required CI check reads job results across all attempts for the PR revision, independently of evidence uploads. A failure blocks that revision even after a passing retry. Missing results cannot establish a pass.

On a new commit, collect outstanding failed plans from the PR's earlier revisions. Replay each distinct plan against the new code. A successful replay clears that plan for the new revision. Replays never consume the budget for fresh cases. Require all replays, fixed tests and fresh cases to pass.

### Overnight and morning handoff

At **5 a.m. Eastern** every day, the [systemd timer on the T3 machine](../README.md#install-the-overnight-timer) triggers the [overnight workflow](../../.github/workflows/overnight.yml) on `main` through the GitHub CLI. This avoids delays in GitHub's scheduler. GitHub runs two parallel one-hour jobs. One explores fresh combinations of Assets, operators and network conditions. The other keeps one Run active under sustained traffic and repeated outages. Both use the PR runner and checks.

If either job finds a failure, publish one `overnight-failures` artifact for that run. Include a short summary per failure, its impact, the tested revision, evidence and the local replay command. A clean run publishes no handoff.

The Atlas project's **Atlas overnight simulator** task in T3 Code starts a new thread daily at **8 a.m. Eastern**. It checks that morning's workflow on `main` and settles the thread only on confirmed success. If it cannot verify the result, it pins a warning.

On failure, the task names the failed check in the thread title and pins the thread. It links the run, explains the impact and includes the evidence and replay command from the [report](../README.md#automation) when available. The task stops there. Ordinary Atlas requests do no automatic lookup.

## Migration and proof

1. Extract the package and run the [Playground tests](../../playground/test/README.md). Include the new folders in the repository's import checks. Verify the standalone bundle with the [Gateway exercise and routed check](../../gateway/README.md#repeat-the-route-and-send-work).
2. Run the first scenario. In separate test runs, omit a Position, deliver work to the wrong Asset and hide the failure reason. Each must fail the corresponding check and show where the discrepancy arose.
3. Move the lab onto the shared launcher. Preserve sign-in, restarts, browser controls, scripted late reports and [wire and history comparisons](../../test/integration/parity.js). Map every [existing assertion](../../test/integration/README.md) on the target branch to its replacement. Run both suites together before removing the old lab and fake Assets.
4. Keep the [five existing CI check names](../../.github/workflows/checks.yml) during migration. Enable network namespaces for the new jobs. Coordinate required checks before retiring any name. Keep component tests independent.
5. Fail a randomized case, retry successfully and verify the same revision stays blocked. Push a new revision and confirm CI replays the failed plan alongside fresh cases before clearing it.
6. Exercise a failed night and then a clean night. Verify the task pins the failure, the evidence is available on request and the clean night's thread settles quietly.
