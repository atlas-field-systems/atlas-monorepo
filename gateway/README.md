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

| Folder within Gateway | Responsibility |
| --- | --- |
| `src/` | [Register Assets, relay work and reports, and manage the Gateway](docs/gateway.md) |
| `cli/` | [Install, configure, run and update Gateways locally](docs/cli.md) |
| `rover/` | Run Scout with the IP Asset end |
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

## Check a routed connection

After the [build](docs/cli.md#pack-the-command), run `bash gateway/test/routed.sh` from the repository root on Linux with user namespaces, util-linux, iproute2, procps and OpenSSL. It packs and installs the CLI offline. Core and the signed-in desk share one network. North and Scout share another. A third namespace routes between them.

The check verifies certificate and key refusal, registers Scout, sends a move, cuts forwarding and compares Core’s recovered trail with Scout’s measurements. It restarts North and checks both IDs and the Task outcome. Exiting removes the networks and temporary installation.

## Install and set up

On Debian or Ubuntu use Node 24.5 or newer with npm. Install the packed file in a user-owned prefix. Use the same account for each command.

```sh
export PATH="$HOME/.local/bin:$PATH"
npm install -g --offline --prefix "$HOME/.local" ./atlas-field-systems-gateway-cli-0.0.0-dev.tgz
atlas-gateway setup
```

Enter `North`, Core's HTTPS address and, if asked, the path to Core's public CA file. Enter the Gateway key at the hidden prompt or press Enter for a local open Run. Choose `ip` and enter `north.trust`. The IP Fieldlink creates that file when you prepare your first rover.

For a scripted setup use the equivalent flags. Replace `--key-file north.key` with `--open` for an open Run. Omit `--ca` for a hosted Core.

```sh
atlas-gateway setup --name North --core "$CORE_URL" --ca "$CA_FILE" --key-file north.key --fieldlink ip --trust north.trust
```

Use [Fieldlink installation](docs/cli.md#fieldlink-installation) to add another package. The [Cable example](docs/fieldlinks.md#write-a-fieldlink) shows both ends and how to check them.

## Prepare a rover

```sh
atlas-gateway rover-file North --id rover-1 --out scout.rover
atlas-gateway start North
atlas-gateway logs North
atlas-gateway logs North --json
```

Keep `north.trust` on the Gateway. Transfer only `scout.rover` privately to Scout and keep its permissions at `0600`. Use a distinct ID and path for each additional rover. Repeat an ID with a fresh path to replace its file. Only the new file can join from then on. A connected rover can finish its drive.

The [build](docs/cli.md#pack-the-command) also produces `gateway/dist/atlas-rover.mjs`. Copy that one program to Scout’s computer. With Node 24.5 or newer and the private rover file on the same local network as North, run

```sh
node atlas-rover.mjs --name Scout --file scout.rover
```

Scout keeps asking until a Gateway verifies its file. A missing or damaged file stops Scout immediately. Scout reports four Positions one second apart unless given work. Stop Scout with Ctrl+C and North with `atlas-gateway stop North`.

For a temporary open Run, keep the Gateway in the foreground and press Ctrl+C to stop it.

```sh
atlas-gateway start --name Test --core "$CORE_URL" --ca "$CA_FILE" --fieldlink ip --trust north.trust
```

A saved Gateway keeps its Run, rover assignments and reports awaiting a reply. On restart it forwards those reports and checks Core’s work history for Task handoffs. See [the CLI guide](docs/cli.md) for storage, logs and packaging.

Gateways that share a private copy of the same trust file can accept the same rover. Scout stays with the current Gateway until it loses contact. A switch or a new Gateway key gives Scout a fresh registration and clears its queue.

When a Run ends, both ends discard waiting reports. North joins the next Run automatically and asks each rover to register again with an empty queue.

## Boot, update and remove

Saved Gateways run as systemd user services. For startup before login, enable lingering once for the account if it is off. This keeps the account’s user services available after logout. Then choose which Gateways start at boot.

```sh
loginctl enable-linger "$USER"
atlas-gateway boot enable North
atlas-gateway start North
```

North restarts after a crash. An explicit stop leaves it stopped until you start it or the next enabled boot. To install a trusted replacement package offline, run

```sh
atlas-gateway update ./atlas-field-systems-gateway-cli-0.0.0-dev.tgz
atlas-gateway stop North
atlas-gateway start North
```

Use the new package’s filename. Update replaces the command for this installation. Each running Gateway keeps its current process until you restart it.

To uninstall, stop and disable each saved Gateway first. The saved folders, trust files and rover files remain private for reuse. To discard North permanently, remove its folder under `$ATLAS_HOME/gateways` (default `~/.atlas/gateways/North`) and its trust and rover files.

```sh
atlas-gateway stop North
atlas-gateway boot disable North
npm uninstall -g --offline --prefix "$HOME/.local" @atlas-field-systems/gateway-cli
```

## Give Scout work

Use an Interface client to [queue Commands and request pause](../packages/atlas-client/README.md#queue-work-and-request-pause). Scout confirms the order and drives to each destination in two one-second steps. It reports the halfway point and the outcome. Home is its starting point. As a ground rover it reports a failure if asked to set altitude.

Pause holds the current Position and queue. Resume continues from there. A link reconnect keeps Scout running and refreshes its work. If Core restarts, Scout keeps driving and the Gateway fills in the trail when Core returns.

If Scout itself restarts, it starts at home and loses any reports it had yet to send. It takes the current queue and settings from its Gateway and starts the unfinished Task again from the beginning. The Gateway waits for Scout to report what happened.
