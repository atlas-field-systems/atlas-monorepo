# Testing Atlas together

From the repository root, use Node 24.5 or newer, OpenSSL and Chrome. Set `CHROME_PATH` if Chrome is outside `/usr/bin/google-chrome-stable`. On a fresh checkout, install the three dependency trees once.

```sh
npm ci --prefix protocol
npm ci
npm ci --prefix interface
npm run test:integration
```

The command builds all three programs and runs two test files at a time. After a build, run one scenario with, for example, `node --test --test-name-pattern="Fly," test/integration/flight.test.js`.

[The lab](lab.js) uses a new local Run, temporary certificates, separate Chrome profiles, a foreground Gateway and one process per [fake Asset](asset.js). The sign-in check uses a normal Run with temporary accounts. The other checks use open Runs. The browser loads the production build. Core answers the page's own requests. The provider fixtures give Core empty vector tiles and flat terrain at 100 m. Test traffic stays on loopback. [Discovery](network.js) uses a private multicast group and an OS-assigned port in place of IP's fixed defaults.

The route uses seed 57. The driver advances each measurement and work confirmation after the preceding check. Each Asset records what it received and reported. [Parity checks](parity.js) follow report IDs through the Gateway's incoming IP frames, its log and Core's diagnostics. They compare the actual values with live records, history and restored state. Chrome's received records give the exact coordinates and timestamps behind the rounded readings. The tests also read the screens, use real controls and pick a rendered trail with the mouse.

## Coverage of the [Testing table](../../core/docs/build.md#testing)

The middle column names a test in this folder. The last column lists existing tests for the other parts of the exercise. Paths there start at the repository root.

| Row and exercise | On the built page | Existing coverage and limits |
| --- | --- | --- |
| 1. Late Position | [Field](field.test.js) checks the marker reading, trail distance, hover and inspection during motion. | `core/test/reports.test.js`, `interface/test/trail.test.js` cover report order and arrivals during the trail fetch. |
| 2. Different rovers | Field checks Scout and Mule controls and readings. [Work](work.test.js) pauses Scout. | Mule has no pause control. `core/test/work.test.js` checks unsupported pause. |
| 3. Unavailable, then offline | [Recovery](recovery.test.js) sends unavailable work and checks refreshed availability and delivery. | `core/test/declaration.test.js`, `gateway/test/fleet.test.js` check fixed support and limits. |
| 4. Unknown declaration | Registration belongs to the Gateway. | `core/test/declaration.test.js`, `gateway/test/trust.test.js` |
| 5. Sparse and detailed sightings | Field checks the radar thread, classification, speed, confidence and history. | `core/test/observations.test.js`, `gateway/test/sightings.test.js` |
| 6. Area and bearing | Field checks the polygon, camera tilt, near and far ground distances, displayed area and restored regions. | `core/test/observations.test.js` checks the initial wedge and delayed terrain. |
| 7. Invalid inputs and limits | [Flight](flight.test.js) checks malformed height, unavailable terrain, missing altitude, ground conversion, ceiling, refusal reason and activity. | `core/test/work.test.js` and `core/test/version.test.js` cover malformed messages. |
| 8. Refused replacement | Flight checks an over-limit replacement and both queues. | Unsupported Commands have no button. `core/test/work.test.js` and `gateway/test/cancel.test.js` cover that refusal. |
| 9. Accepted replacement | Flight checks outstanding cancellations, pending replacement and Asset confirmation in two browsers. | `core/test/browser/consumer.test.js` checks one atomic update. |
| 10. Done before running | Work checks late reports, notices, History order and empty queues after restart. | `core/test/work.test.js` checks the earlier instants. |
| 11. Delayed first outcome | Work checks a newest-first sequence, the empty queue and unresolved work on System. | `core/test/work.test.js` runs all 24 permutations. |
| 12. Early completion | Work checks a one-millisecond offset in history and on the page. | `core/test/work.test.js` checks the exact restart boundary. |
| 13. Installed Plugin restart | Installation is a CLI operation. | `core/test/docker/install.test.js`, `core/test/plugins.test.js` |
| 14. Plugin control | [System](system.test.js) grants and removes control and checks real Plugin requests. | `core/test/plugins.test.js` checks feeds, identity and expiry. |
| 15. Blank Admin password | Setup precedes the page. | `core/test/installer/core.test.js` |
| 16. Confirm two pending Tasks | Work drags a Task to the front in one browser and checks the wanted order, the last confirmed place and the confirmation marks in both. A drag cut short by another screen, a lost Core or the Task starting sends nothing. | `core/test/browser/consumer.test.js`, `gateway/test/work.test.js` |
| 17. Native device format | The Fieldlink handles conversion before the page sees the reading. | `gateway/test/fleet.test.js`, `gateway/test/cli.test.js`, `core/test/version.test.js` |
| 18. Plugin Job without Assets | System shows declared Jobs. The page has no Job editor or results screen. | `core/test/browser/consumer.test.js`, `core/test/plugins.test.js` |
| 19. Late browser | Field compares both trails and keeps live changes visible during inspection. | `core/test/rover.test.js`, `interface/test/trail.test.js` |
| 20. Ownership and handoffs | Recovery checks Core, Gateway and Asset cancellations. Work races cancellation against a second operator and completion. | `core/test/work.test.js` checks two Gateways and privacy. `gateway/test/cancel.test.js` checks wire traffic. |
| 21. Interrupted connections | Recovery cuts the links separately and together. Work checks disabled controls, double-clicks, unanswered work and recovery. | `core/test/loss.test.js` and `gateway/test/reconnect.test.js` cover both detection orders and Run modes. |
| 22. Switch Gateways | Recovery restarts the same Gateway. A user cannot choose an Asset's Gateway on the page. | `gateway/test/saved.test.js`, `gateway/test/restart.test.js` cover switching. |
| 23. Stale work outside queues | Work checks System, cancellation and Core restart while the Asset is away. | `core/test/work.test.js` covers delayed outcomes. |
| 24. Buffered reports | Recovery checks both buffers, newest-first delivery, trails and catch-up. | `gateway/test/outage.test.js`, `core/test/contact.test.js` check independent backlogs. |
| 25. One disconnected Interface | Work checks both operators, the stale picture, missed history and no replay. The notice opens exactly what the outage hid. Two outages in a row, a failed read and a late report keep each one's events apart. The notice turns red and names a failed Task, a lost Asset or a lost Gateway, and stays quiet for one that is back. | `core/test/client.test.js`, `core/test/activity.test.js` check the reconnect data. |
| 26. Three roles | System checks Operator sign-in and reload in a normal Run, open-Run Admin actions, malformed numbers, refused settings, offline management and a device that just left. | `core/test/access.test.js`, `core/test/management.test.js` check role boundaries. |
| 27. Core restart during work | Recovery checks the same ID, Task, gap measurements and cancellation. It also restarts the Asset and Gateway and reloads Chrome. | `gateway/test/restart.test.js` |
| 28. Maintenance during a Run | Only the CLI can stop Core, change modes or update it. | `core/test/installer/maintenance.test.js` |
| 29. Maintenance after Run end | The page ends a Run and starts another. Stopping for maintenance belongs to the CLI. | `core/test/installer/maintenance.test.js`, `core/test/run.test.js` |
| 30. End Run review | System reviews running work, backs out, cancels, waits for confirmation and separately ends with work outstanding. Another operator ending the Run closes an open confirmation. | `core/test/run.test.js` |
| 31. Buffered reports at Run end | System checks fresh registration, empty work, no stale measurements and the unchanged archive. | `gateway/test/run.test.js`, `core/test/maps.test.js`, `core/test/files.test.js` cover other modes, cached maps and files. |

Field also draws an area and measures a distance on the map. The drawing survives a reload without reaching Core and the measurement goes. A second tab follows its changes. When Core does not answer Share, the page says so and sends nothing again. After Share, both browsers see it, an edit by the other operator and the deletion. `core/test/features.test.js` covers the other shapes and refusals. Exact outlines are compared in the records delivered to Chrome. The map exposes a trail hit target and ground area readings, but no way to read every painted polygon vertex.
