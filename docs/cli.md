# Gateway CLI

For a normal installation, the Gateway runs directly on the host without Docker. The CLI installs Fieldlinks and starts and stops Gateway instances. The examples below show the planned command syntax.

## Configuration

Each Gateway has its own name, Core address, and choice of Fieldlink. A normal Run uses a separate Gateway API key for each instance. For a local Core, supply its public CA file. A [local open Run](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md#run) needs no API key.

The CLI asks for common settings first. The selected Fieldlink defines the remaining options. For example, IP can ask for a listening address and port, and LoRa can ask for a serial port and frequency. All settings can also come from command-line flags for automated tests.

The [Simulator's run manager](https://github.com/atlas-field-systems/atlas-simulator/blob/main/docs/simulator.md#starting-a-run) runs the same Gateway in an isolated container. It supplies the Core address, public CA file, and Gateway key automatically.

## Saved and temporary Gateways

| Mode | Example | Lifetime |
| --- | --- | --- |
| Saved | Use `atlas-gateway setup` to save a Gateway named `sim`. Start it with `atlas-gateway start sim`. | Runs in the background after the terminal closes. You can enable automatic startup at boot for each saved Gateway. |
| Temporary | Use `atlas-gateway start --fieldlink ip ...` with the rest of the settings supplied at startup. | Runs in the foreground without saving a configuration. A software-in-the-loop test in CI can start and stop the process directly. |

Both modes run the same Gateway. A laptop can run `sim` over IP and a saved Gateway named `field` on a USB radio at the same time.

## Fieldlink installation

The IP Fieldlink comes with the Gateway. Installing a package with `atlas-gateway fieldlink install @my-org/lora` makes it available to every Gateway on that computer. Each instance selects one installed Fieldlink.
