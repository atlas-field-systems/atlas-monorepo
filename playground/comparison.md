# Playground design comparison

**Candidate 2 is the base.** It covered browser origin checks, map access and the rover’s queue in one design. Astra independently picked the same candidate. All three kept Core, Gateway and IP real and shared one control API.

Scores out of five, shown as initial assessment / Astra review.

| Candidate | State ownership | Typed controls | Startup and isolation | Observable results | Modules |
| --- | --- | --- | --- | --- | --- |
| 1 · Host session | 4 / 3 | 3 / 3 | 3 / 3 | 4 / 2 | 4 / 4 |
| 2 · Independent views | 4 / 4 | 4 / 4 | 5 / 5 | 5 / 4 | 4 / 4 |
| 4 · Participant controls | 3 / 3 | 2 / 2 | 4 / 3 | 4 / 2 | 4 / 4 |

- **From 1** keep the host session, separate supervisor and explicit link targets. The host can stay attached when loading a new Run.
- **From 2** keep the same-origin Interface bridge, host map access, shared rover transitions and Run-scoped actions. Confirm the entire expected order. Only start or finish a specific Task.
- **From 4** separate configured limits, measured traffic and Core observations. The network module owns each profile and its temporary cuts.

The [probes](experiments/README.md#architecture-checks) confirmed the browser and terrain paths with fixtures. They also showed why we dropped 2’s Gateway wrapper. It exposed receipts earlier but changed the Fieldlink type displayed in Atlas. Use standard IP and fill in receipt times after forwarding. Drop 4’s inferred waiting counts because Core cannot locate each pending report.

The [type sketch](architecture.md#control-contract) passed strict TypeScript checking against the repository packages. Full application checks follow implementation. The configured Grok provider was unavailable, leaving three candidates. Astra performed the comparison at the owner’s request.
