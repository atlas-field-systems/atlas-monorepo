# Build

The [Atlas overview](systems.md) describes the whole system. The component blueprints record design decisions.

## Planning work

Start with a goal and a check that shows it works. For example, an operator who joins late should see Scout's current Position immediately. Open a second browser after Scout moves, inspect an earlier point on the trail and check that the live Position keeps updating. The [integration tests](../../test/integration/README.md) show which checks already exist.

GitHub specs and sub-issues are optional. For a fresh rehearsal, follow the order below and keep the work on one integration branch.

## Rehearsals

1. **Atlas Protocol.** [Review the JSON examples](#protocol-review) first. Build the standalone package after the owner approves the shapes. Keep Protocol unpinned throughout rehearsals.
2. **Core.** Build [Core](core.md) against the current `protocol/` package in the repository. Use the [shared client](../../packages/atlas-client/README.md) in Node to stand in for connected programs. Exercise the real API, including registration, live updates, Tasks, permissions and history. The build and its checks must run without Gateway, Interface or Simulator source.
3. **Core and Gateway.** Repeat the Core checks. Add the real Gateway, both IP Fieldlink ends and the software rover. Verify discovery, movement, offline work and reconnection through the shared client. A clean Gateway restart must let the same Asset receive queued work.

For the first Core exercise, [watch Scout move](../README.md#first-open-run) and inspect the [captured records](../evidence/01/README.md).

For each fresh build after Protocol review, give the builder the current blueprints and the current Protocol package. Leave out previous implementations, Core API schemas and test suites. Reviewers can run earlier tests separately after the build.

Stop after each rehearsal. Review the results and any new design decisions with the owner before expanding scope. Update the blueprints when the design caused a problem. Leave coding mistakes to the build. The [first visible Atlas milestone](systems.md#a-rovers-first-run) follows when the Interface is in scope.

## Protocol review

Start with [examples of the final JSON](../../protocol/README.md#review-the-draft). During design review, iterate only on these examples. Defer schemas, code generation, validators and tests until the owner requests implementation.

After review, build the standalone package from the approved examples using JSON Schema (Draft 2020-12). Generate TypeScript types and validators and check passing and failing examples.

During the Core rehearsal, capture examples that expose problems in Protocol, including cancellation and late Task or queue reports. Review them with the owner after the rehearsal. Fix confirmed Protocol issues in the schemas, examples and tests together, then rerun the affected checks.

Reserve the first version pin for the first real release at `0.0.1`.

## API review

Get each new message shape approved in review. Keep exact shapes in the [schemas](../../packages/atlas-api/schema.ts) and describe the [API](api.md) and [Protocol](../../protocol/README.md) in plain words.

## Publishing

- The Atlas client library and the CLIs are public packages on npm.
- Core and Interface images are public images on GitHub's container registry.
- The Core CLI is the npm package `@atlas-field-systems/core-cli`, run as `atlas-core`. Core's image is `ghcr.io/atlas-field-systems/atlas-core`.

## Changing Asset support

- For a known type using existing capabilities, exercise its combination through registration, Core and the Interface. A type never determines support.
- For a new type, add it explicitly to the [Atlas Protocol](../../protocol/README.md), API checks and Interface. Reuse the existing controls and views.
- For a new Command, Report or Setting, define its meaning and limits in the Protocol. Check Core validation, API schemas, the shared client and dedicated Interface behavior. The Gateway normally needs no changes. Check whether the [Fieldlink](../../gateway/docs/fieldlinks.md) needs new encoding.
- Apply the [version rule](api.md#version-check) to API message changes. Check all affected clients together.

## Map data adapters

Core gets map tiles and terrain through adapters. Each service has its own folder, such as `openfreemap/` and `mapterhorn/`. An adapter fetches and downloads from its service and converts what it gets into the standard form Core stores and serves (see [Map data](api.md#map-data)). Anything specific to one service, such as download limits, stays in its adapter. A new provider, or a new kind of map data later, means a new adapter.

- **OpenFreeMap**: downloads an area in batches of at most 3,000 tiles, one after another, with no Admin step between them. OpenFreeMap has agreed to Core caching its tiles and downloading areas this way.
- **Mapterhorn**: uses Mapterhorn at full detail. Where Mapterhorn has no regional source, its heights are Copernicus GLO-30, measured from EGM2008, and the adapter converts them to EGM96 with NGA's published geoid grids. Where a regional source exists (Mapterhorn lists each source's area), the heights come from a national survey whose sea-level reference Mapterhorn doesn't record, so they pass through unchanged, usually within a meter or two of EGM96. One test compares a sample of flat, open spots with NASADEM, which uses EGM96, to catch heights that are far off.

## Testing

Run Core tests in parallel against real Core instances. Test clients use real connections. Test Core's decisions separately from the client's connection handling and record updates. Control time except when checking real contact timeout behavior.

Run the [component checks](../../README.md#automated-checks) as each participant enters scope. Keep the Node checks independently runnable. Check browser support separately. During the Gateway rehearsal, connect a Gateway from another network in a normal authenticated Run. Use a local open Run only for tests on the same host.

See the [browser scenarios and component checks](../../test/integration/README.md#scenarios).

When rehearsing the Interface, exercise operator behavior through the actual browser. Compare [timestamped logs](systems.md#logs) across components when debugging.
