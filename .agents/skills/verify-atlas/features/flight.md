# Flight

An operator can send Pilot to a height above the ground and see why a destination exceeds its limits.

## Sub-features

- Takeoff, Move, Return home and Land
- Queue replacement and altitude history

## How to get to it (user POV)

Open Pilot on the map and choose **Take off**. Right-click a point, choose **Move Pilot here** and set **Above ground**. Use **Do it now** to replace existing work. Open the full screen for altitude history.

## Driving it with the Atlas lab

The [flight scenarios](../../../../test/integration/flight.test.js) use Pilot with a 250 m ceiling and terrain at 100 m above sea level.

```bash
node --test --test-timeout=300000 test/integration/flight.test.js 2>&1 | tee "$proof/flight.log"
```

- Send a Move at 151 m above ground. Check the refusal in History and unchanged Tasks and queues in Core. At 50 m, Pilot receives 150 m above sea level.
- Replace two Tasks. Both show **Cancel requested** until Pilot confirms the cancellations. Return home and land, then check the second browser shows 100 m.

## Gotchas

The missing terrain scenario deliberately withholds heights. Positions still update and **Send** stays disabled.
