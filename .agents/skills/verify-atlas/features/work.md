# Shared work

Two operators see the requested order and the order Scout has confirmed.

## Sub-features

- Sending, dragging and cancelling Tasks
- Pause and resume
- Missed activity after an outage

## How to get to it (user POV)

Select Scout on the map. Right-click a destination and choose **Move Scout here**, then **Send**. The second operator can choose **Return home**. Drag a waiting Task above another to reorder it.

## Driving it with the Atlas lab

The [work scenarios](../../../../test/integration/work.test.js) open separate operator sessions for the same rover.

```bash
node --test --test-timeout=300000 test/integration/work.test.js 2>&1 | tee "$proof/work.log"
```

- Drag T2 above T1. Both pages show **Awaiting Asset** until Scout confirms the new order. Check the confirmed queue in Core.
- Pause Scout, disconnect one screen and resume from the other. On reconnect, the first screen shows the current queue and its notice opens just the missed activity.

## Concurrent pointer check

Place the pointer over **Send** before the second operator requests **Return home**. Wait for **Add to queue** to appear, then press and release at the original coordinates. A fresh locator click would follow the button if it moved. Keyboard activation exercises a different path.

```bash
node --test --test-timeout=300000 --test-name-pattern='^A queue change under the pointer' test/integration/work.test.js 2>&1 | tee "$proof/pointer.log"
```

Verify **Cancel** stays in place and Scout receives Return home followed by Move with no cancellations. When adding a similar check, include adjacent controls that could move under the pointer.

## Gotchas

Releasing the drag submits the change. Moving the pointer alone leaves the queue intact.
