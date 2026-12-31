---
name: verify-atlas
description: Verify Atlas operator workflows in Chrome with the built Interface, Core and Gateway. Use for Playground and Interface parity, Asset movement, concurrent operators, map, Task, flight, recovery and Run changes.
---

# Verify Atlas

## Launch

Pick the operator action and an independent observation that would prove it. Run from the repository root with Chrome and OpenSSL.

- Use the [Atlas lab](../../../test/integration/README.md) for controlled reports, permissions and separate operators. Install its dependencies once per worktree and run `npm run build:integration` after changes.
- Use [Playground setup](../../../playground/README.md#start) for rover behavior or changes across both screens.

## Drive

Choose a file from the [lab scenarios](../../../test/integration/README.md#scenarios) or [Playground scenarios](../../../playground/test/README.md#coverage-matrix). Omit the name pattern to run the whole file.

```bash
bash .agents/skills/verify-atlas/run.sh test/integration/work.test.js '^A queue change under the pointer'
bash .agents/skills/verify-atlas/run.sh playground/test/screens.test.mjs '^Mule:'
```

For new behavior, extend the nearest scenario with the [existing controls](../../../test/integration/parity.js).

- For concurrent clicks, keep the pointer at the original coordinates while the other operator acts. A locator click follows a moving button. Check adjacent controls too.
- Use separate browsers to distinguish shared changes from device-local ones.
- For movement, check measured Positions against the requested route, including after arrival. A running Task can follow the wrong route.

Let teardown finish. Report what appeared in Chrome, what Core or the Asset received for the same Run and ID, and the saved log path. Name anything the scenario did not verify.
