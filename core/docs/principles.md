# Principles

- Plan the whole system. [Build Atlas Protocol first, then rehearse Core](build.md#rehearsals), and add the Gateway once the owner is confident in Core.
- Core decides the shared state. Gateways, Interfaces and Plugins use one [Atlas API and client library](api.md) to read it and request changes. Keep decisions that affect multiple systems in the [Atlas blueprint](systems.md).
- Define shared meanings once in the [Atlas Protocol](../../protocol/README.md). Compose small Commands, Reports and Settings. Add one only when a real need calls for it.
- A Gateway owns its subnetwork through its Fieldlink. Carry the Asset's declaration and data faithfully over whatever format the link needs.
- Start with real use. Add recovery rules when an observed problem calls for them. Use earlier Atlas designs as background.
- Core checks permissions, inputs, support and limits. The Asset decides how to execute the work and reports what happened.
