# Principles

- Plan the whole system. [Start each task with a goal and a check that shows it works](build.md#planning-work).
- Core decides the shared state. Gateways, Interfaces and Plugins use one [Atlas API and client library](api.md) to read it and request changes. Keep decisions that affect multiple systems in the [Atlas blueprint](systems.md).
- Define shared meanings once in the [Atlas Protocol](../../protocol/README.md). Compose small Commands, Reports and Settings. Add one only when a real need calls for it.
- A Gateway owns its subnetwork through its Fieldlink. Carry the Asset's declaration and data faithfully over whatever format the link needs.
- Start with real use. Fix problems that normal use would hit. Fix an unlikely one only if it could stop Atlas, lose data, show operators something false or make an Asset do the wrong thing. List the rest in the PR. Code for unlikely cases makes Atlas harder to change. Use earlier Atlas designs as background.
- Tools exist to help us change Atlas. When a tool and Atlas disagree, change the tool. Do it in the same PR so the tool keeps working.
- Core checks permissions, inputs, support and limits. The Asset decides how to execute the work and reports what happened.
- Stopping never waits for new work. The Gateway sends a pause, or a cancellation of work the Asset may already have, as soon as it arrives. A late stop can't be taken back. New Tasks wait until Core has recorded their [handoff](../../gateway/docs/gateway.md#cancelling-a-task).
