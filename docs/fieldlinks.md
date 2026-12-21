# Fieldlinks

A Fieldlink works like a replaceable USB cable. The Gateway and the Asset exchange complete Atlas messages through the same SDK on every Fieldlink. Only the two ends need to agree on what travels between them.

```text
Gateway
   ↕  Fieldlink SDK using Atlas Protocol types
Fieldlink · Gateway end
   ↕  IP or radio, using the Fieldlink's own messages
Fieldlink · Asset end
   ↕  Fieldlink SDK using Atlas Protocol types
Asset
```

The Gateway end runs inside the Gateway and can serve many Assets. Each Asset end serves exactly one Asset. A simulated Asset uses the same Fieldlink code as a physical one.

## What the Fieldlink owns

- Access to the network or radio hardware and the settings it needs.
- Connection acceptance, local identities, and contact decisions for each Asset.
- Its own messaging, encoding, compression, delivery, and reconstruction of complete Atlas messages.

For example, the Gateway hands the Fieldlink a rover's entire wanted Task queue. An IP Fieldlink might send it in full. A LoRa Fieldlink might send only the changes. The Asset end reconstructs the whole queue before the rover sees it.

The same rule applies in reverse. The rover gives its end a complete Observation. If that end compresses it, the other end rebuilds it before the Gateway sees it.

A change to compression can stay inside the Fieldlink. A change to how the rover drives can stay inside the rover. Both depend on the Atlas messages they exchange.

## Local identity

Each Fieldlink decides how to recognize a returning Asset. It gives the Gateway a stable local ID unique among the Assets it serves. A radio link might use a hardware address or let the base station assign an ID.

For IP, configure the local ID at the Asset end. For example, 20 simulated rovers on one computer can use `rover-1` through `rover-20` on the same Gateway. A rover keeps its local ID when its IP address or display name changes. Only the Gateway maps that ID to Core's Asset ID.

## Fieldlink SDK

The Gateway repo publishes one TypeScript SDK for both ends, with types from the [shared Atlas Protocol package](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md) and tests for both ends. It defines what each side supplies.

- **Before registration** the Asset supplies its Protocol version, name, description, and currently available Commands. The Fieldlink supplies the local identity and decides contact.
- **At registration** the Gateway adds its own Gateway ID and any current Asset ID when it asks Core to register the Asset. It returns the assigned Asset ID and last Observation thread number to the Asset.
- **For work** the Gateway supplies the complete ordered queue with each Task's ID, Command, and inputs, plus cancel requests and requested settings. An Asset receiving a move-to Task gets the destination with it.
- **In return** the Asset supplies its actual queue, Task updates, available Commands, applied settings, reports, Observations, and files. The Gateway adds the IDs Core needs to route its requests.

A Fieldlink declares its own [configuration options](cli.md#configuration). The Gateway can load a new implementation without a change to Gateway code.

## One project per Fieldlink

Each Fieldlink is an independent package. Both ends live in the same project so their authors can change and test them together.

Atlas maintains its packages under `fieldlinks/` in this repo. The planned packages are IP (`fieldlinks/ip/`), LoRa (`fieldlinks/lora/`), and FRLC (`fieldlinks/frlc/`). The bundled IP Fieldlink is the reference implementation.

Third parties can build and distribute packages from their own repos. Atlas and third-party Fieldlinks use the same SDK and load the same way.
