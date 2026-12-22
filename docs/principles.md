# Principles

- Plan the whole system. Prove the normal path early with a digital rover, then build through the rest of the plan.
- Core owns the shared facts. Keep one [Protocol](protocol.md) for all clients and one [Atlas blueprint](systems.md) for decisions that cross repositories.
- Keep the IP connections simple. Let each Fieldlink handle the constraints of its own network or radio.
- Start with real use. Add recovery rules when an observed problem calls for them. Use earlier Atlas designs as background.
- Keep Asset behavior provisional. Examples explain the exchanges a Gateway supports. The Asset designer decides how the device operates.
