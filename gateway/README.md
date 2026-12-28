# Atlas Gateway

A Gateway uses the shared Atlas client library to connect to one Core over IP. Each Gateway runs one Fieldlink that can serve many Assets. Even a rover on Core's Wi-Fi goes through a Gateway.

Every Gateway sees the full live operation across the field. Only the Gateway that registered a rover can relay work to it or report on its behalf. Core keeps operator identities and administrative data private.

## Software rover

Scout follows a preset route until an operator sends work. The Gateway registers it automatically and forwards its Positions. An operator who joins late sees the rover's current location and can trace its whole route from Core's Run history.

The Gateway runs on Debian and Ubuntu. It ships with both ends of the TypeScript IP Fieldlink for private networks and can load other installed Fieldlinks. LoRa and FRLC come later.

## Example setups

- A laptop runs an IP Gateway for rovers on Wi-Fi and digital Assets at another site on the same private network.
- A computer with two radios runs one Gateway per radio. Each has its own connection to Core.
- A test starts a temporary IP Gateway for 20 simulated rovers. They use the same Fieldlink as physical rovers.

## Design

Start with the [Atlas blueprint](../core/docs/systems.md) for how the systems work together.

| Planned folder within Gateway | Responsibility |
| --- | --- |
| `src/` | [Register Assets, relay work and reports, and manage the Gateway](docs/gateway.md) |
| `cli/` | [Install, configure, run and update Gateways locally](docs/cli.md) |
| `sdk/` | [Define and test what the Gateway exchanges with a Fieldlink](docs/fieldlinks.md#fieldlink-sdk) |
| `fieldlinks/` | [Keep both ends of each Atlas-maintained Fieldlink together](docs/fieldlinks.md#one-project-per-fieldlink) |

The Gateway uses the same [Atlas API](../core/docs/api.md) as other clients. Core owns shared state and the [Core side of the connection](../core/docs/gateway.md). The Gateway owns discovery and transport on its subnetwork through its Fieldlink. It relays the Asset's [Protocol capabilities](../protocol/README.md) as declared. The Asset implements them.

## Repeat the route and send work

From the repository root, run `npm ci` once with Node 24.5 or newer and OpenSSL, then run

```sh
npm --prefix gateway run exercise
```

The exercise creates and copies a private rover file, then starts Core in an open Run, a foreground Gateway and a separate Scout process. It advances Scout's one-second drive interval between checks so the second desk always joins at the second point. All connections are real. It compares both desks and the full trail with Scout's measurements before stopping the programs.

Open `gateway/dist/exercise/` for the rover, Gateway and Core logs, `live.json`, the late desk's `first-picture.json`, the final `trail.json` and a single report across all three logs in `trace.json`.

The same exercise also runs separate drives with operator requests. In `drive.json`, follow a move through pause, resume, completion and return home. In `unsent.json`, Core records a cancellation while Scout is away. Neither the Task nor its cancellation appears on the link when Scout returns.

Each work example saves both directions of the IP Fieldlink as received, Core’s picture and work history, and the rover’s own log. Compare `requested.json` with `after-handoff.json` to see when a requested cancellation becomes final. See `replace.json` and `refused.json` for accepted and refused replacements.

In `outage.json`, Scout drives through five seconds of silence. Compare the one-point trail before contact returns with the full three-point trail afterwards. The live Position jumps straight to the destination while the halfway point fills the gap in history.

In `restart.json`, compare the two assignments for Scout. North stops, a desk queues work while it is away, and Scout returns as A1 and confirms the waiting Task.

In `switch.json`, Scout moves from North to South and back. Each switch starts a fresh queue and leaves unfinished work with the old registration. Restarting North alone keeps the current queue.

Surveyor sends all five Observation location forms in `sightings.json`. In `file.json`, compare the matching file hashes, the Asset credit and the Positions recorded during the transfer.

## Prepare a rover

After building, run this command from the repository root. Omit the flags to answer prompts.

```sh
node gateway/dist/cli/index.js rover-file --trust "$HOME/north.trust" --id rover-1 --out "$HOME/scout.rover"
```

Keep `north.trust` on the Gateway. Transfer only `scout.rover` privately to Scout and keep its permissions at `0600`. You can add a rover while the Gateway runs. Use the same trust file with a different ID and output path.

To replace a rover file, repeat the command with the same local ID and a fresh output path. Only the new file can join from then on. A rover already connected can finish its drive.

With a local open Core running, start the Gateway and rover in separate terminals. Supply Core's HTTPS URL and public CA path in the first terminal.

```sh
node gateway/dist/cli/index.js start --name North --core "$CORE_URL" --ca "$CA_FILE" --fieldlink ip --trust "$HOME/north.trust"
node gateway/dist/rover/index.js --name Scout --file "$HOME/scout.rover"
```

Scout logs `looking` and keeps asking until it finds a Gateway that verifies its file. You can start either program first. If another Gateway answers, Scout logs why it skipped that Gateway and keeps looking. A missing or damaged file stops Scout immediately.

Once connected, Scout reports four Positions one second apart unless given work. Both programs stay in the foreground until stopped. The exercise confines discovery to loopback with `ATLAS_IP_INTERFACE=127.0.0.1`.

## Restart a Gateway

Add `--instance "$HOME/north"` to the start command to save North. Use a separate private folder for each instance. Omit the flag to run a temporary Gateway.

In an open Run the folder holds the Gateway ID. In a normal Run also supply `--key-file "$HOME/north.key"` with the Core key alone in a private file (mode `0600`). Use the same folder, key and trust file on each start.

North saves the Run, rover assignments and reports awaiting a reply. On restart it forwards those reports and checks Core’s work history for Task handoffs. If you change the key, Scout gets a fresh registration. North discards reports saved for the old registration. Scout brings its unsent measurements, clears its old work and waits for new work.

When a Run ends, both ends discard waiting reports. North joins the next Run automatically and asks each rover to register again with an empty queue.

## Give Scout work

Use an Interface client to [queue Commands and request pause](../packages/atlas-client/README.md#queue-work-and-request-pause). Scout confirms the order and drives to each destination in two one-second steps. It reports the halfway point and the outcome. Home is its starting point. As a ground rover it reports a failure if asked to set altitude.

Pause holds the current Position and queue. Resume continues from there. A link reconnect keeps Scout running and refreshes its work. If Core restarts, Scout keeps driving and the Gateway fills in the trail when Core returns.

If Scout itself restarts, it starts at home and loses any reports it had yet to send. It takes the current queue and settings from its Gateway and starts the unfinished Task again from the beginning. The Gateway waits for Scout to report what happened.
