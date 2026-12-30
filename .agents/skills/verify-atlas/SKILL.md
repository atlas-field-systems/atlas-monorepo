---
name: verify-atlas
description: Verify Atlas operator workflows in Chrome with the built Interface, Core and Gateway. Use for map, Task, flight, recovery and Run changes that cross system boundaries.
---

# Verify Atlas

Pick the operator action and expected result in the [feature map](features/README.md). For checks confined to one component, use its [own suite](../../../README.md#automated-checks).

## Launch

Run from the repository root in Bash with Node 24.5 or newer, OpenSSL and Chrome. Install once per fresh worktree, then rebuild after code changes.

```bash
npm ci --prefix protocol && npm ci && npm ci --prefix interface
npm run build && npm --prefix gateway run build && npm --prefix interface run build
```

Each test starts its own [lab](../../../test/integration/lab.js) on loopback with temporary certificates, data and Chrome profiles. The lab waits for “Open Run, no sign-in” in Chrome, a listening Gateway when needed and an assignment for each test Asset. No development server or account is needed.

## Doctor

Check the tools and build outputs before driving. Set `CHROME_PATH` for a different Chrome installation.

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

For new behavior, extend the matching scenario. Use [the existing controls](../../../test/integration/parity.js) such as `await map(page, "Scout")` and `await button(page, "Return home").click()`. The lab supplies fake Assets and map data. Drive the production page and check what Core or the Asset actually received.

## Evidence

Keep the test name and log under `$proof`. Report the operator action, what appeared in Chrome and which independent observation confirmed it. For example, compare the displayed queue with the order Scout received. A passing test covers only the assertions it ran. See the [coverage table](../../../test/integration/README.md) for checks outside the browser.

## Cleanup

Let the test runner finish. Its teardown closes the browsers, links and processes and deletes the temporary Run. Check that the scenario passed in the saved log and include its path with the result.
