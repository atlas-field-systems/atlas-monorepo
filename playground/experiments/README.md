# Playground design experiments

Atlas revision `725be66`, Node 26.15.1, headless Chrome 159, Linux. These probes reuse test fixtures to test choices behind the [approved Playground design](../README.md).

## What changed the design

**Keep the real Gateway and IP Fieldlink.** In [the browser experiment](controls.mjs), a client acting as a Gateway declared lost contact and sent a newer Position. Core accepted both and Chrome showed the new reading alongside **Lost**. This is valid for reports already at the Gateway. A simulated Gateway would have to decide which readings could actually reach it and implement the delivery rules.

Through real IP, Scout lost contact while returning home. The driver moved it and reported a failure. Chrome held the old Position, and Core still had T1 running. Restore delivered the failure, cleared the visible queue and brought the trail to two points. Report IDs, Gateway frames, Core diagnostics, history and browser records agreed. A browser panel and a Node driver alternated calls to the same function. This proves the shared action model. A standalone service and agent transport remain to be built.

**Separate the device from its link.** [The network probe](links.mjs) used Linux traffic control on loopback inside a disposable network namespace. It selected the actual IP Fieldlink port and a dedicated transparent Gateway relay port. A separate client watched Core directly. [Raw measurements](measurements.jsonl) include the first run in lines 1 through 10, the expanded repeat in lines 11 through 24 and the per-Asset run from line 25.

| Condition | Median to Gateway | Median to Core observer |
| --- | ---: | ---: |
| Baseline | 1 ms | 3 ms |
| Hold a reading before sending for 100 ms | 101 ms | 103 ms |
| Add 100 ms from Asset to North | 100 ms | 103 ms |
| Add 100 ms from North to Core | 1 ms | 102 ms |

Nine sequential Positions per row, measured from creation to Gateway frame and to observer update on the same machine. The repeat was within 1 ms for each median. An operator looking only at Core would see nearly identical delay in three different situations. Use an Asset hold for late measurements and traffic shaping for degraded connections.

| Probe | Observed result | Design consequence |
| --- | --- | --- |
| Silent loss toward North | Core showed the Asset lost after 5.00 s. North stayed connected. The new fix never reached North until restoration. | Show the last confirmed handoff. |
| Silent loss from North toward Core | Core showed North lost after 4.64 s. North recorded one pending report on disk. Both outages recovered the missing point. | Select a shared link to affect all connected Assets. |
| Explicit disconnect | Browser action to observed contact loss took about 0.12 s, including panel polling. | Separate disconnect from silent loss. |
| 5% random packet loss | The queue counted 7 drops. All 100 Positions arrived. The slowest took 208 ms. | Show packet and report counts separately. |
| 100 ms delay with 25 ms jitter | Time to Gateway ranged from 78 to 150 ms in the first sample. | Show observations alongside the configured delay. |
| Delay either return path by 100 ms | Median time to Core acceptance was at most 1 ms. Pause reached the Asset in 101 ms versus 1 ms normally, five changes per condition. | Distinguish accepted, received and applied. |
| Two simultaneous 48 KiB uploads sharing the Fieldlink | Both completed in 52 ms uncapped, 1,103 ms at 1 Mbit/s and 576 ms at 2 Mbit/s. Downloaded bytes matched. | Show shared capacity and payload throughput separately. |

These are local observations with IP traffic. A radio model needs its own evidence. The final test gave the second Asset a private loopback address. Discovery stalled when Linux answered it from that new address. Setting the reply source to North's listening address fixed discovery. A two-way cut then isolated A2 while A1 continued to report. After restoration A2 rejoined with its buffered fix. Use a stable private address for each simulated Asset and the Gateway's listening port for shared limits. [Separate app-level link checks](../../gateway/test/link.test.js) isolated one rover in each direction and tested a TCP reset. The [Cable example check](../../gateway/test/cli.test.js) also ran a local socket Fieldlink alongside IP, completed work and detected removal of the cable directory. Keep the SDK for alternate transports. The cable example cannot demonstrate IP packet behavior.

## Reuse and usability

- [Saved setup](setup.mjs) loaded the same file into two fresh Runs. Scout received A1 and then A2 when connection order reversed. Both times the driver used the setup key to target Scout, Mule kept moving and the failure reached Core after reconnection. Keep setup keys separate from assigned Atlas IDs.
- [Development fleet](fleet.mjs) launched the existing field and feed scripts against a temporary Core and one real Gateway. Nine Assets reported Positions, Scout moved and both Plugins supplied Observations within 2.2 s of launching the actors in the first run. This excludes the build, Core and Gateway startup. Flat terrain replaced external tiles. Drover required its own launch.
- [Layout walkthrough](layout.mjs) used Chrome at 728 and 1280 px. Both layouts hid the four number fields by default and restored a cut link in one click in the preview. Selecting Slow, opening Advanced, changing jitter and direction, then applying retained 100 ms delay and 1,000 kbit/s. Neither layout overflowed. The check establishes reachability. Only a person can judge which feels easier.
- All 24 existing [integration scenarios](../../test/integration/README.md) passed across Field, Recovery, Work, Flight and System. They covered two operators, sign-in, sensors, Plugin control, Task changes, outages and Run changes.

## Architecture checks

These additional probes ran in a temporary directory. The commands below reproduce the original design experiments.

- **Isolated Core with Chrome on the host.** Forwarded HTTPS and WebSocket traffic over a private Unix socket. While traffic from North to its relay was blocked, Chrome showed Scout as Lost. A separate observer stayed live and read three trail points. Core accepted Return home from Chrome. After restoration the same Scout completed T1 and the trail held six points. Chrome used the built Interface with test certificate handling and static file routing.
- **Maps.** Core's `mapFetch` hook used a separate host socket. Three requests to a fixture provider returned 100 m through the shared client's `heightAt`. Live providers and browser certificate setup remain unverified.
- **Gateway visibility.** Stock IP reported its earlier receipt time after reconnecting. A temporary SDK wrapper emitted an event during the outage, but changed the Fieldlink type visible to Core from `ip` to `observed-ip`. Neither case showed the Position at Core until restoration.
- **Explicit disconnect.** Suppressing discovery for one private address and closing its established TCP connection left the IP Asset end running. It delivered a Position recorded offline when discovery resumed, keeping A1.

## Reproduce

From the repository root after the [Atlas build](../../.agents/skills/verify-atlas/SKILL.md#launch), use Chrome, Linux user and network namespaces, and iproute2 with netem.

```sh
node playground/experiments/links.mjs
unshare --map-root-user --net bash -ec 'ip link set lo up; node --test --test-timeout=22000 playground/experiments/fleet.mjs'
node --test --test-concurrency=1 --test-timeout=90000 playground/experiments/{controls,setup}.mjs
node playground/experiments/layout.mjs
node --test --test-concurrency=1 --test-timeout=300000 test/integration/*.test.js
(cd gateway && unshare --map-root-user --net bash -ec 'ip link set lo up; node --test --test-timeout=35000 test/link.test.js')
(cd gateway && node --test --test-name-pattern='^An installed Cable' test/cli.test.js)
```
