# Atlas

Start with the [principles](core/docs/principles.md), [build plan](core/docs/build.md) and [system boundaries](core/docs/systems.md). Follow the [component index](README.md) to the relevant blueprint.

Work in a separate worktree for implementation. Open or merge a pull request only when the owner asks.

Keep application internals private to their folders. [Protocol](protocol/README.md) defines what Assets can do. Core owns shared state. Connect to the [Atlas API](core/docs/api.md) through the [shared client](packages/atlas-client/README.md). Check every affected client when the API changes.

## Working with P-Stack

Start from the requested outcome and name the observable result that would prove it. Use `poteto-mode` only when explicitly requested.

Run the [checks](README.md#automated-checks) for the systems you changed. For operator workflows, use [verify-atlas](.agents/skills/verify-atlas/SKILL.md) to exercise the built Interface against Core and Gateway. Report the action, observed result and any checks left unrun.

## Checks for recurring mistakes

| Rule | Enforcement |
| --- | --- |
| After Return home, use Core's earliest allowed Position for the next route. | [legsOf](interface/src/legs.ts) requires the Asset and checks the measurement time. The [Move test](test/integration/work.test.js) checks the draft before and at arrival. |
| Keep an operator's target under the pointer as live data changes. | [Field](test/integration/field.test.js) advances the clock across a minute. [Work](test/integration/work.test.js) changes the queue under Send and checks what Scout receives. |
| In Atlas browser scenarios, retry only a press that hit a disabled button. | [clickButton](test/integration/parity.js) watches each press. [Operators](playground/test/commands.test.mjs) disables Pause as the pointer arrives and checks the other screen and Scout. |
| A rover keeps physical readings across Runs and accepts work only while assigned. | [resetWork and AtRover](playground/model.ts) clear work and require an assignment to receive it. The [rover test](playground/test/rover.test.ts) delivers old work between Runs. |
