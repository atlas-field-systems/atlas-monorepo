---
name: verify-atlas
description: Verify Atlas operator workflows in Chrome with the built Interface, Core and Gateway. Use for Playground and Interface parity, Asset movement, concurrent operators, map, Task, flight, recovery and Run changes.
---

# Verify Atlas

Pick the operator action and expected result in the [feature map](features/README.md). For checks confined to one component, use its [own suite](../../../README.md#automated-checks).

## Launch

Run from the repository root in Bash with OpenSSL and Chrome. Choose the environment that can demonstrate the expected result.

- **Playground** drives both screens in one private Run. Use it for simulated Asset behavior and changes that should cross between Playground and Atlas Interface. Run `npm run playground:setup` on Linux with Node 26, iproute2 with netem and permission to create user and network namespaces. See [Playground setup](../../../playground/README.md#start).
- **Atlas lab** drives the Interface with scripted Assets. Use it for controlled reports, permissions and multi-operator interactions. With Node 24.5 or newer, install once per fresh worktree and rebuild after code changes.

```bash
npm ci --prefix protocol && npm ci && npm ci --prefix interface
npm run build && npm --prefix gateway run build && npm --prefix interface run build
```

Both suites start their own services and Chrome profiles. The [lab](../../../test/integration/lab.js) waits for “Open Run, no sign-in” in Chrome, a listening Gateway when needed and an assignment for each test Asset.

## Doctor

Check the tools and build outputs before driving. The lab accepts `CHROME_PATH` for a different Chrome installation. Playground uses Playwright's Chrome channel.

```bash
node --version && openssl version && "${CHROME_PATH:-/usr/bin/google-chrome-stable}" --version &&
  test -r core/dist/index.js && test -r gateway/dist/cli/index.js && test -r interface/dist/index.html
```

## Drive

In the same shell, prepare a directory for this run, then run the command in each relevant feature file.

```bash
set -o pipefail
proof=$(mktemp -d /tmp/verify-atlas.XXXXXXXX)
echo "$proof"
```

For one scenario, insert a test name filter before the file path, such as `--test-name-pattern="^An open trail"` for Scout's trail in Field. Check that the named test ran.

For new behavior, extend the matching scenario. Drive the production page with [the existing controls](../../../test/integration/parity.js) and check what Core or the Asset received. When another operator can change a control under the pointer, follow the [concurrent pointer check](features/work.md#concurrent-pointer-check).

### Playground and Interface

Choose a scenario in the [coverage matrix](../../../playground/test/README.md#coverage-matrix). Use [screens](../../../playground/test/screens.mjs) to act in one UI, check the other and confirm the same event through the independent Playground client. Match the Run, Asset and Task or report ID.

```bash
ATLAS_EVIDENCE="$proof" node --test --test-timeout=300000 --test-name-pattern='^Mule:' playground/test/screens.test.mjs 2>&1 | tee "$proof/mule.log"
```

For movement, compare the requested destination with measured Positions and check what happens after arrival. A Task can be running while the rover follows the wrong route.

- In **Manual**, confirm the queue and verify Mule stays put until Start. Check both screens show the chosen point and the Task remains running until Finish.
- In **Auto**, send Mule to a different point. Check Atlas shows completion and the next three rover Position reports stay at that point.

For a patrolling Asset, check its expected route after completion.

## Evidence

Keep the test name and log under `$proof`. Report the operator action, what appeared in Chrome and which independent observation confirmed it. For example, compare the displayed queue with the order Scout received. A passing test covers only the assertions it ran. See the [coverage table](../../../test/integration/README.md) for checks outside the browser.

## Cleanup

Let the test runner finish. Its teardown closes the browsers, links and processes and deletes the temporary Run. Check that the scenario passed in the saved log and include its path with the result.
