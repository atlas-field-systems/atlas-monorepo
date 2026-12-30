# Field

Inspect an earlier reading while the live map keeps moving.

## Sub-features

- Trails and live readings across browsers
- Camera coverage and radar sightings
- Measurements and shared drawings

## How to get to it (user POV)

Open the map from Home. Select Scout and pick a point on its timeline or rendered trail. Choose **Back to live** to leave inspection. Open **Observations** for sightings or **Geo features** for **Measure** and **Area**.

## Driving it with the Atlas lab

The [field scenarios](../../../../test/integration/field.test.js) provide Scout, sensors and a second browser.

```bash
node --test --test-timeout=300000 test/integration/field.test.js 2>&1 | tee "$proof/field.log"
```

- Pin the first fix. The live Position advances, the inspected value stays put and a late browser sees the same distance travelled.
- Tilt Lens and send two radar reports. Both browsers show Beacon's ground area as 376 m² and one aircraft with two reports and 81% confidence.
- Draw Camp and reload. Only this device sees it until Share. Both operators see the later rename and deletion.

## Gotchas

Two tabs share local drawings. Use the second browser to prove what another device sees.
