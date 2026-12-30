# Recovery

Follow the same Task as Scout loses contact and rejoins.

## Sub-features

- Queued work and cancellation during contact loss
- Buffered Positions and recovery after restarts

## How to get to it (user POV)

Select Scout on the map. Watch **Contact**, choose **Return home** while contact is lost and inspect the queue when Scout reconnects. Reopen Scout after a reload.

## Driving it with the Atlas lab

The [recovery scenario](../../../../test/integration/recovery.test.js) controls the links to Scout, Gateway and the browser separately.

```bash
node --test --test-timeout=300000 test/integration/recovery.test.js 2>&1 | tee "$proof/recovery.log"
```

- Rejoin after each interruption. Check the same Scout ID, **Return home T1** and the latest Position. Earlier measurements fill the trail.
- Cancel queued work while disconnected, then cancel T1 after reconnecting. Only T1 reaches Scout. The queue empties when Scout confirms cancellation.

## Gotchas

When Scout loses contact, Core still accepts work. When the browser shows **Core lost**, the operator cannot submit work.
