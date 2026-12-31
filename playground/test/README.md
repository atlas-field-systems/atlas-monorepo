# Playground and Atlas Interface parity

The [rover](screens.test.mjs), [operator](commands.test.mjs), [link](connectivity.test.mjs) and [device](devices.test.mjs) scenarios in Chrome drive Playground and the built Atlas Interface against the same private Run. Each scenario starts its own Core, Gateway and rover processes. The browser uses flat test terrain and empty map tiles. A separate Playground client reads rover state, Gateway receipts and Core's picture.

Run the [setup](../README.md#start) once. From the repository root, run all Playground checks or select a scenario by the name in the first column.

```sh
npm --prefix playground test
node --test --test-timeout=300000 --test-name-pattern='^Recovery' playground/test/connectivity.test.mjs
node --test --test-timeout=300000 --test-name-pattern='^Flight' playground/test/devices.test.mjs
```

Set `ATLAS_EVIDENCE` to a directory to keep screenshots. The [Playground CI jobs](../../.github/workflows/checks.yml) split the suite across three runners so Chrome draws one scenario at a time. Set `PART=1/3`, `2/3` or `3/3` before `npm --prefix playground test` to repeat a single part.

## Coverage matrix

| Scenario | Operator action | Evidence across screens |
| --- | --- | --- |
| Setup | Find Scout, change task responses and delay, save and reload | The setup survives. Atlas reconnects to a fresh Run with an empty queue. A new Return home finishes in Playground and Atlas History. |
| Roster | Join and leave as Jordan | Jordan appears and disappears in Playground People and Atlas System. |
| Roster | Add Brook immediately and stage Trail on Ridge | Atlas shows Brook via Ridge. Trail appears only after Connect and keeps its ID across disconnect and reconnect. |
| Roster | Cut Ridge's DataLink | Both Ridge rovers lose contact. Scout stays reachable via North. Both Ridge rovers return on restore. |
| Operators | Send Move and Return home from separate browsers on flat maps and drag the second Task ahead | Two operators create distinct requests. Playground shows the received and confirmed orders separately. Both Atlas queues agree before and after confirmation. |
| Operators | Pause, attempt a start, resume, cancel running work and finish the remaining Task | Scout rejects the paused start. Both operators see the same running Task, cancellation and final queue. |
| Navigation | Move Scout in Playground, append a destination and replace the queue in Atlas | The map reading follows Scout. The rover receives the chosen destination, cancels the old Tasks, drives there automatically and returns home. |
| Mule | Send two map destinations, first with Manual responses and then Auto | Mule stays put until Start, reaches the selected point and waits for Finish. Auto finishes the next Move and the next three position reports stay there. |
| Flight | Add a quadcopter, take off, try a high Move, fly to a valid point, return and land | Above the ceiling, Atlas shows a refusal and no Task reaches the aircraft. At 50 m above test terrain, the aircraft, Core and Atlas agree on 150 m above sea level. Land restores takeoff availability. |
| Sensors | Aim the camera, report a beacon, then send battery and radar data offline | Atlas shows the projected ground area. The battery and first radar report reach Core after restore. A second report updates the same aircraft thread, confidence and speed. |
| Plugin | Request Return home before, during and after granting Patrol control in Atlas | Playground reflects the grant and revocation. Core refuses both unauthorized requests. Only the allowed Task reaches Mule and names Patrol as its creator. Atlas shows Lost on disconnect. |
| Recovery, Scout Fieldlink | Cut one rover's link during work | Atlas names Scout in the loss notice. Mule stays in contact. |
| Recovery, North uplink | Cut the shared DataLink during work | Atlas names North and counts two unreachable Assets. Both lose contact while Core stays live. |
| Both Recovery cases | Move and fail offline, then restore and move again | Atlas keeps the old position and running Task until restore. Both screens then show the failure reason. Atlas shows the offline fix at failure time beside the newer live fix, plus the notice and Activity entry. |
| Handoffs | Cut both links, fill Activity, reload, and restore North | Each link keeps its last receipt. Mule's Fieldlink shows the buffered report when North forwards it. |
| Profiles | Apply Slow, edit each direction, move Scout and clear the profile | Check the configured delay, jitter and rate, minimum delivery time to North, matching report IDs, both traffic directions and the position in Atlas. |
| Overlap | Drop all DataLink traffic, issue and cancel work, then restore one link at a time | Mule recovers first. Scout receives only the surviving Task after its Fieldlink returns. |
| Runs | End a Run with work in progress from Atlas, then select Empty and Two rovers | Rover assignments change Runs. Old work clears from Atlas and Playground, including Activity. Both screens follow the new setup. |
| Runs | End the Run while Scout is cut | The old Task disappears. Playground rejects Finish and keeps the old Task out of Activity after Scout rejoins. |

## Other checks

- The [browser tests](controls.test.mjs) check script updates while a developer edits a link, fractional delays, lost connections, and contact and Activity for an empty Gateway whose key matches an unrelated Asset.
- The [session tests](lifecycle.test.ts) cover operator and Gateway registration, old work and delayed receipts after a Run change, offline sensor settings, setup replacement during packet loss and startup cleanup.
- The [server tests](server.test.ts) cover an Interface rebuild during a session and a slow reader catching up to the latest frame.
- [Live API](live.test.ts) checks offline fixes, Gateway receipt timing, stale actions, and registration order. It also checks that a delayed discovery reply cannot reconnect Mule after Disconnect.
- [Network](network.test.ts) checks bandwidth limits and compares packet loss and jitter with configured values on private loopback. For each Fieldlink direction, 1,200 UDP packets test loss against a five-standard-deviation binomial bound, exact drop counters, median delay and the middle 80% of delays. For the shared DataLink, two TCP streams test the aggregate rate and 100 messages each way check delay and jitter. Chrome checks visible settings, traffic, complete loss and recovery.
- [Rover](rover.test.ts) checks flight status after failure and cancellation, takeoff and return altitude over different terrain, and Moves across the date line. [Staged movement](staged.test.ts) checks that Mule returns to its saved home after a move before registration.
- [Setup](setup.test.ts) checks validation. The [Atlas integration suite](../../test/integration/README.md) independently exercises the Interface with its own fixtures, including missing terrain and Core restarts.

When adding a Playground control, add a row and a browser assertion for what the operator sees on the other screen. For work sent from Atlas, check what the rover actually received.
