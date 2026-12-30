# System

An operator can manage connections and review outstanding work before ending a Run.

## Sub-features

- Plugin permission and Gateway settings
- Fieldlink restart and Run changes

## How to get to it (user POV)

Open **System** from Home. Select Patrol for **May command Assets** or North for **Restart Fieldlink**. Review unfinished Tasks before choosing **End Run**.

## Driving it with the Atlas lab

The [System scenarios](../../../../test/integration/system.test.js) create an open Run and register the participants each check needs.

```bash
node --test --test-timeout=300000 test/integration/system.test.js 2>&1 | tee "$proof/system.log"
```

- Grant and remove control. Patrol's requests succeed only while allowed. Restart North's Fieldlink and check that Scout regains contact.
- Back out of **End Run**, cancel the running Task and check the Run stays open. End it with another Task outstanding. Both browsers join the new Run, old work stays in the archive and buffered reports stay out of the new picture.

## Gotchas

These checks use an open Run. The [access tests](../../../../core/test/access.test.js) cover role restrictions.
