# Systems around Core

A rough outline, so Core is built to fit the systems around it.

## How they connect

Core is the only hub. Gateways, Plugins, and Interfaces communicate through Core. Assets connect through a [Gateway](gateway.md), even on the same network as Core.

Core and its clients use the shared Protocol package to check messages and apply changes to the picture. Each client gets its view of the picture on connect, then changes. Clients use the package instead of reimplementing Core's rules.

## The systems

- **Core**: one per field. Owns the shared picture, Tasks, Observation regions, map data and fusion.
- A **[Gateway](gateway.md)** relays work to Assets and reports back to Core. Many Gateways can connect to one Core.
- **Asset software** owns the actual Task queue and decides how to carry out Tasks. Core keeps the wanted queue and compares the two.
- The **Simulator** connects simulated Assets through a Gateway just like physical Assets.
- **Interface**: the operator app, in a browser. Several can connect. Gets the full picture on connect, then changes. Owns how things look. Core owns the facts.
- **Plugins**: optional programs beside Core. Use the same API as the Interface and Gateways, with no special access. May create Tasks, upload files and send Observations, such as an ADS-B feed. Can take jobs. See [plugins.md](plugins.md).
- **Fusion**: a swappable module inside Core. Observations in, Tracks out. Designed later, once there is real sensor data.
- **Command-line tools**: install, run and update the systems on the Core machine. See [Command-line tools](#command-line-tools).

## Command-line tools

Core and each Plugin run in their own Docker container on one Linux machine. Command-line tools set them up. None of them connect to Core as clients. They may use the Protocol package's definitions, such as its version. Anything done while Core runs, such as accounts, API keys and the operating area, happens in the Interface.

- **Admin CLI**: a menu. Installs systems, updates everything installed, checks that the installed systems use the same Protocol version, and opens a system's own CLI. Exiting that CLI returns to the menu. "Update everything" installs the latest Core and Interface released together, so their versions match, and pulls each Plugin's latest image (see [Running](plugins.md#running)). It restarts any running system, which ends the Run (see [Run](protocol.md#run)), and says so.
- **Core CLI**: starts and stops Core, starts an open Run, makes the machine's certificate (see [Certificates](#certificates)), creates the first Admin account, resets passwords and creates Admins (see [Accounts](core.md#accounts)), edits Core's config file, installs, starts and stops Plugins and holds their settings, and updates Core. Setup and update pull the released Core image. Every management command lives in the Core CLI. Core's own program only runs the server.
- **Interface CLI**: starts and stops the local Interface and runs the guided step where each device trusts the local CA.

Each system's CLI also works on its own, without the Admin CLI. All are installed with `npm install -g`, and Node is the only prerequisite. The Core CLI's setup installs Docker if it is missing, on Debian and Ubuntu at first. Every command works without the menu, with flags and JSON output, so agents can use it.

## Certificates

Certificates should never need the owner's attention.

- During setup, the Core CLI makes one local certificate authority (CA), valid for 10 years, and signs one certificate for the machine with it.
- The certificate covers the machine's host name, `localhost`, its current network addresses and Core's container name.
- Core always serves with it, hosted or local. The local Interface uses the same certificate, taken from the Core CLI.
- When Core starts, the Core CLI remakes the certificate if the machine's addresses changed or it is close to expiry. A Core CLI command also remakes it. Devices trust the CA, not the certificate, so nothing needs trusting again.
- Who trusts the CA: each browser device once, in the Interface CLI's guided step. The step shows a plain (not secure) local address and a QR code that serve only the CA file. The device opens it, installs the CA, then opens the Interface's secure address. Each Gateway machine once, by copying the CA file and pointing the Gateway's config at it. Plugins get it from the Core CLI.
- Hosted: the owner points the Cloudflare Tunnel at Core. Browsers and hosted Gateways see Cloudflare's certificate and need no CA.

## Clocks

In the field, each machine keeps its clock synced using NTP or, on Assets, GPS. Atlas compares times from different machines and never corrects them.

In the field, Core uses real time for timestamps and timers. The [Simulator design](https://github.com/atlas-field-systems/atlas-simulator/blob/main/docs/simulator.md#mission-time) calls for accelerated runs by default. All participants will share mission time, including for contact timeouts. The clock waits for everyone to finish the work due at each moment so changing speed preserves what happens and when.

## Logs

Every system (Core, Gateway, Asset software, Interface, Plugins) writes its own logs, timed in UTC to the millisecond. An agent can collect them all and merge them into one timeline of what happened everywhere at any moment. This is mainly for debugging simulations, such as long end-to-end runs in CI.

## Repos

- **atlas-core** owns Core, the Core CLI, and the shared Atlas Protocol.
- **[atlas-gateway](https://github.com/atlas-field-systems/atlas-gateway)** owns the Gateway, its CLI, the Fieldlink SDK, and the Fieldlinks maintained by Atlas.
- **Interface**: its own repo, with the Interface CLI.
- **Admin CLI**: its own repo.
- **Asset software**: its own repo, started when the first real Asset arrives.
- **Simulator**: its own repo. It runs against the copies of Core and the Gateway checked out next to it. One T3 project tracks all the Atlas repos, so every agent gets fresh copies of all of them side by side.

Separate repos are deliberate. Every Protocol change means updating the other repos, which pushes Protocol to be right early and changed rarely.
