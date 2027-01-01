# Testing Atlas together

From the repository root, use Linux with unprivileged network namespaces, iproute2, Node 26, OpenSSL and Chrome. Set `CHROME_PATH` if Chrome is outside `/usr/bin/google-chrome-stable`. On a fresh checkout, install the dependencies once. Use `npm run build:integration` to build without running the suite.

```sh
npm ci --prefix protocol
npm ci
npm ci --prefix interface
npm run test:integration
```

Set `PART=1/5` to repeat one CI shard. For a single scenario after building, use the [operator runner](../../.agents/skills/verify-atlas/SKILL.md#drive).

## Scenarios

| Operator goal | Browser scenario | Separate checks |
| --- | --- | --- |
| Inspect a trail during motion, follow sightings or share a drawing | [Field](field.test.js) | [Late reports](../../core/test/reports.test.js), [terrain](../../core/test/observations.test.js), [other shapes](../../core/test/features.test.js) |
| Send, reorder, pause or cancel work across browsers | [Work](work.test.js) | [All 24 report orders](../../core/test/work.test.js), [delivery](../../gateway/test/work.test.js), [cancellation](../../gateway/test/cancel.test.js) |
| Set a height or replace queued work | [Flight](flight.test.js) | [Atomic updates](../../core/test/browser/consumer.test.js), [malformed requests](../../core/test/version.test.js) |
| Lose contact, restart or rejoin | [Recovery](recovery.test.js) | [Connection loss](../../core/test/loss.test.js), [Gateway switches](../../gateway/test/saved.test.js), [buffered reports](../../gateway/test/outage.test.js) |
| Sign in, manage a Gateway, grant control or end a Run | [System](system.test.js) | [Roles](../../core/test/access.test.js), [Plugin Jobs](../../core/test/plugins.test.js), [maintenance](../../core/test/installer/maintenance.test.js) |

All 28 scenarios from the original lab keep their names and assertions in the same five files. Field now supplies dated readings and waits for the actual minute change. The shared launcher replaces the old process and socket controls. The added Recovery scenario checks Scout’s live marker, trail, queue and failure reason through a silent Fieldlink cut. See [Simulator](../../simulator/README.md) for evidence and replay.

The [Simulator lab](../../simulator/lab.js) runs on loopback with temporary certificates, separate Chrome profiles and [scripted Assets](../../simulator/devices.js). It uses flat terrain at 100 m and empty vector tiles. Only the sign-in scenario requires accounts. [Parity checks](parity.js) use the records behind rounded readings. The page exposes trail hit targets and ground area readings, but does not expose every painted polygon vertex.
