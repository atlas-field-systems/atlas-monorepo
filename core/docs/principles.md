# Principles

- Plan the whole system. Prove the normal path early with a digital rover, then build through the rest of the plan.
- Core decides the shared state. Gateways, Interfaces and Plugins use one [Atlas API and client library](protocol.md) to read it and request changes. Keep decisions that affect multiple systems in the [Atlas blueprint](systems.md).
- Keep the IP connections simple. Each Fieldlink handles its own network or radio. Assets can use their native formats.
- Start with real use. Add recovery rules when an observed problem calls for them. Use earlier Atlas designs as background.
- Keep Asset behavior provisional. Examples explain the exchanges a Gateway supports. The Asset designer decides how the device operates.
