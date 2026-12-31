# Atlas Simulator requirements

Simulator will run Atlas's integration tests on every pull request. It must catch failures within individual systems and disagreements between them, including failures that only appear under load or after extended use. A developer should be able to tell what went wrong from the failed run alone.

## Coverage

Migrate the [existing integration tests](../../test/integration/README.md) to Simulator, preserving their coverage. Each system keeps its focused component tests. The suite as a whole must exercise every Atlas system. Include only the participants each scenario needs.

Use production software wherever possible. Simulate the participants and connection conditions the test needs to control. Simulated Assets communicate through the same Fieldlinks and Gateways as physical Assets.

Automate operators through the [shared client](../../packages/atlas-client/README.md) when testing Atlas behavior directly. For operator workflows, drive the real Interface in a browser. Check what the operator can see and do. Receiving the right record in the browser alone cannot prove the screen is correct.

## Shared simulation

Simulator and [Playground](../../playground/README.md) must share one implementation of Asset behavior and network conditions. Simulator drives automated tests. Playground lets people and agents explore interactively.

- Simulated Assets declare their capabilities, follow routes, manage Task queues, execute work and report sensor readings and outcomes.
- Scenarios can vary latency, bandwidth, packet loss and connectivity independently on Asset and Gateway links.
- Replace the [software rover](../../gateway/README.md#prepare-a-rover) with the same simulated rover. A user must still be able to start Scout on another computer with its private rover file, join an existing Gateway over the IP Fieldlink, report Positions along a route and accept work. This must work without Playground or the Simulator test runner.

Terrain visibility and more realistic vehicle motion can come later. An independent world model and mission scoring are outside the initial scope.

## What to check

Run all applicable checks continuously in every scenario. Each scenario can add checks for the behavior it exercises.

| Check | Expected behavior |
| --- | --- |
| Correctness | Atlas keeps working, preserves data and its meaning, and shows operators what it knows. It enforces permissions, capabilities and limits. Only the intended Asset receives and executes authorized work. |
| Convergence | After communication recovers, each participant catches up on the information it should share. Live state and history agree with the reports that produced them. |
| Timeliness | From the first run, measure how long information takes to reach each participant under healthy conditions. Use observed baselines to set pass/fail thresholds later. |

For example, cut Scout's Fieldlink during a Task. Scout moves and reports a failure while offline. The Interface can still show the last known Position and running Task with contact marked lost. After recovery, check that the missing Positions appear in the trail, the latest Position stays current and the operator sees the failure reason.

## Running in CI

Use real time for all scenarios, including contact timeouts. Atlas systems keep their normal clocks.

- On every PR, run fixed scenarios and a time-limited batch of fresh randomized scenarios in parallel. Vary Asset behavior, operator actions and network conditions. Keep the wait for PR results short.
- Every day at 5 a.m. Eastern, run longer randomized and endurance scenarios on `main` independently of PR checks.

Every scenario reports pass or fail. A fixed or randomized failure blocks that PR revision even after a passing retry. On a new commit, replay the PR's outstanding failed plans alongside fresh tests. The new revision must pass both the replays and the regular checks.

## Morning handoff

When the overnight run finds a failure, save a report for the next agent working on Atlas. At the first interaction after the run, briefly tell the owner what failed, why it matters and where to find the evidence. The owner can also ask about the overnight run directly.

A clean run leaves no handoff artifact and prompts no message. [CI and replay](architecture.md#ci-and-replay) describes how the agent finds the report.

## Investigating a failure

Each failure report must include the following evidence.

- A summary of the failed check, expected behavior and actual result.
- A chronological timeline across participating systems, including operator actions, Asset state and changes to network conditions.
- Relevant logs from each participant and screenshots for browser scenarios.
- The scenario, configuration, inputs, software versions, random seed when applicable and one command to rerun locally with the same settings.

A rerun recreates the test conditions. Real timing and outcomes can vary, so preserve the original evidence.
