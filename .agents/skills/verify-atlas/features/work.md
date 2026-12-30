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

## Gotchas

Releasing the drag submits the change. Moving the pointer alone leaves the queue intact.
