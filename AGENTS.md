# Atlas

Work in a separate worktree. Open or merge a PR only when the owner asks. Use `poteto-mode` only on explicit request.

Name the observable outcome first. Run the [affected checks](README.md#automated-checks), including every affected client for API changes. Use [verify-atlas](.agents/skills/verify-atlas/SKILL.md) for operator workflows. Report the action, observed result and checks left unrun.

## Checks for recurring mistakes

| Rule | Enforcement |
| --- | --- |
| After Return home, use Core's earliest allowed Position for the next route. | [legsOf](interface/src/legs.ts) requires the Asset and checks the measurement time. The [Move test](test/integration/work.test.js) checks the draft before and at arrival. |
| Keep an operator's target under the pointer as live data changes. | [Field](test/integration/field.test.js) advances the clock across a minute. [Work](test/integration/work.test.js) changes the queue under Send and checks what Scout receives. |
| In Atlas browser scenarios, retry only a press that hit a disabled button. | [clickButton](test/integration/parity.js) watches each press. [Operators](playground/test/commands.test.mjs) disables Pause as the pointer arrives and checks the other screen and Scout. |
| A rover keeps physical readings across Runs and accepts work only while assigned. | [resetWork and AtRover](packages/atlas-simulation/model.ts) clear work and require an assignment to receive it. The [rover test](playground/test/rover.test.ts) delivers old work between Runs. |
