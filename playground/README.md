# Atlas Playground

Run Playground beside Atlas Interface. Change what the rovers do and what gets through each link. Core, Gateway, IP Fieldlink and Interface run their normal software.

## Start

Use Linux with Node 26, OpenSSL, iproute2 with netem, and permission to create user and network namespaces. Run these commands from the repository root. The setup command installs dependencies and builds Atlas. Repeat it after changing Atlas components.

```sh
npm run playground:setup
npm run playground
```

Open the printed Playground URL. Open Atlas Interface from Playground on the other screen. The Interface uses a temporary self-signed certificate for 127.0.0.1. Expect a browser warning on first visit. The terminal prints the local certificate path.

Each launch starts a private open Run. All operators have Admin access. Only local programs can reach the loopback ports. Press Ctrl+C to stop the session and remove its temporary data.

## First five minutes

Select a rover or a link in **Network** to open its controls on the left. **Find** (Ctrl+K) searches rovers, Gateways and links. Drag the sidebar edge to resize it.

1. Start with **Two rovers**. Select Scout and set Task responses to **Manual**. Scout patrols between Tasks. Mule holds its position until commanded. Both report through North.
2. Send **Return home** in Atlas Interface. Wait for Scout to receive the Task in Playground. Confirm the queue and start the Task.
3. Cut Scout's Fieldlink. Wait for **Lost** in Interface. Move Scout, then fail the Task with the reason "Wheel stuck". Core still shows a running Task. Mule stays in contact.
4. Restore the link. The failure reaches Core, the queue empties and the missing fixes enter the trail.
5. Repeat with North's DataLink cut instead. Both trails stall. On recovery, North reports when it received the failure during the outage.

**Cut** silently drops traffic in both directions. **Disconnect** closes the rover's connection and suspends discovery. **Restore** removes the cut and keeps the configured limits. Upstream runs toward Core. The DataLink shares its limits across the Gateway's rovers. A Fieldlink profile applies to one rover. Rates show bytes per second. Drops count packets over the displayed sample interval.

Each link shows the last receipt and forwarding times that the Gateway logged after Core responded. The times stay visible during a cut, even after the receipt leaves the latest 100 entries in **Activity**. A missing receipt does not tell you how many reports are waiting.

## Movement and Tasks

In **Two rovers**, try a map Move with Mule. **Auto** confirms, starts and finishes the Task. **Manual** waits for **Confirm queue** and **Start**, then drives to the same destination. The Task stays running at the destination until you select **Finish** or **Fail**. Pause stops movement in both modes.

Scout resumes its patrol after a Task ends. Mule stays where you sent it. A saved setup uses its own routes. Use a single starting point for any Asset that should hold position between Tasks.

## Flight, sensors and plugins

- **Add → Asset → Quadcopter**. Set the starting altitude to the local ground height above sea level. Use **Take off** in Atlas, choose a destination with **Above ground**, then return and land. Takeoff climbs 60 m by default. A script can specify a target altitude above sea level. Takeoff fails if the target is at or below ground. The ceiling is 150 m above the starting ground height. Return home holds altitude unless the aircraft is at or below the launch ground height. In that case it returns with the same clearance above home as it had when it started back. Land uses local terrain. If terrain is unavailable, Playground keeps the last known ground height.
- **Add → Asset → Sensor**. Set the altitude of the camera above sea level. Report battery, set camera elevation and select **Spot beacon** to send a camera bearing. **Track aircraft** updates the same radar track with the selected confidence. Inspect both in Atlas **Observations**.
- **People → Connect Patrol**. Select an Asset and request **Return home**. In Atlas **System**, select Patrol and toggle **May command Assets**. Core decides whether each request goes through. **Disconnect Patrol** leaves the Plugin visible as Lost in Atlas.

## Make a setup

Start empty with `npm run playground -- --empty`. Add a Gateway and stage a rover. Connect the rover when you want the Gateway to register it. Add people to open separate Interface connections.

Save the setup as JSON. The first point in each route is the starting Position. A one-point route stays still. The file keeps people, Asset types, routes, response modes and link profiles. Connect Patrol separately in each new setup. Live movement, temporary cuts, Tasks and credentials stay out of the file.

Load the file in the browser or start with `npm run playground -- --setup path/to/setup.json`. Loading creates a new Run. Keep using the same Playground window and agent connection. Atlas assigns fresh IDs.

## Drive the same session from Node

Use `--port 4191` to choose a stable control port. Import the [client](client.ts) in a script at the repository root. This example cuts Scout's link and restores it after Core reports lost contact.

```js
import { attach } from "./playground/client.ts";

const api = attach("http://127.0.0.1:4191", "Field script");
const link = { kind: "field", rover: "scout" };
let run;
for await (const frame of api.watch()) {
  const id = frame.rovers.find(r => r.key === "scout")?.assignment?.assetId;
  const contact = frame.core.picture.assets.find(a => a.id === id)?.contact.status;
  if (!run && contact === "yes") {
    run = frame.run;
    const cut = await api.act(run, { kind: "cut", link });
    if (!cut.applied) throw Error(cut.reason);
  } else if (run && run !== frame.run) {
    break;
  } else if (run && contact === "no") {
    console.log(await api.act(run, { kind: "restore", link }));
    break;
  }
}
```

[Action and Frame](../packages/atlas-simulation/model.ts) define the controls and observations. Each frame is a complete snapshot. Slow readers skip intermediate frames and catch up to the latest state. An applied receipt means the simulation acted. Read the Core picture to confirm delivery. To issue an operator Command, connect the [Atlas client](../packages/atlas-client/README.md) to `frame.interfaceUrl` with the printed certificate as `NODE_EXTRA_CA_CERTS`. The [live test](test/live.test.ts) exercises both clients together.

The [action types](../packages/atlas-simulation/model.ts) include `battery`, `tilt`, `observe`, `patrol` and `recall`. The setup key `rovers` includes all Asset types. Omit `type` for a rover, or use `"quadcopter"` or `"sensor"` with one route point including `altitude`. Look for received observations in `frame.core.picture.observations` and Patrol permissions in `frame.patrol`.

## Check the tool

Run `npm --prefix playground run check` and `npm --prefix playground test`. The browser scenarios need Google Chrome. See the [coverage matrix](test/README.md) for what each screen verifies and how to run one scenario. The [architecture](architecture.md) explains the process boundaries. The [design experiments](experiments/README.md) and [layout study](review.html) record the original decisions.
