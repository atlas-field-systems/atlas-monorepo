# Playground and Atlas Interface parity

The [rover](screens.test.mjs), [operator](commands.test.mjs), [link](connectivity.test.mjs) and [device](devices.test.mjs) scenarios in Chrome drive Playground and the built Atlas Interface against the same private Run. Each scenario starts its own Core, Gateway and rover processes. The browser uses flat test terrain and empty map tiles. A separate Playground client reads rover state, Gateway receipts and Core's picture.

Run the [setup](../README.md#start) once. From the repository root, run all Playground checks or select a scenario by name.

```sh
npm --prefix playground test
node --test --test-timeout=300000 --test-name-pattern='^Recovery' playground/test/connectivity.test.mjs
node --test --test-timeout=300000 --test-name-pattern='^Flight' playground/test/devices.test.mjs
```

Set `ATLAS_EVIDENCE` to a directory to keep screenshots. The [Playground CI jobs](../../.github/workflows/checks.yml) split the suite across three runners so Chrome draws one scenario at a time. Set `PART=1/3`, `2/3` or `3/3` before `npm --prefix playground test` to repeat a single part.

## Coverage matrix

| File | Scenario names |
| --- | --- |
| [Rovers and sessions](screens.test.mjs) | Setup, Roster, Runs, Mule |
| [Operators](commands.test.mjs) | Operators, Navigation |
| [Devices](devices.test.mjs) | Flight, Sensors, Plugin |
| [Links](connectivity.test.mjs) | Recovery, Handoffs, Profiles, Overlap |

When adding a control, check what the operator sees on the other screen. For work sent from Atlas, verify what the rover received. The [Atlas lab](../../test/integration/README.md) covers missing terrain and Core restarts separately.
