# Build

How Core gets built. The other repos keep their own build plans.

## Stack

- Core and the Protocol package are TypeScript on Node, the same language as the Interface.
- Protocol rules are written once as JSON Schema in the shared package. TypeScript checks are generated from it. Other languages use the same schemas.
- Exact message shapes live only in the JSON Schemas. protocol.md stays plain words. A ticket that adds a message gets its shape approved in review.
- Every JSON message and HTTPS reply has a shared schema and check, including [Run history](core.md#history) and job results. Core checks every change it creates against the schema before writing it to the log.
- What a Gateway receives is built by picking the fields it may see, never by removing fields, so new fields stay private by default.
- Each Run's log is one append-only file in Core's data folder, named by its start time, with one change per line (JSON Lines).
- Accounts, API keys and ID counters live in SQLite.
- Gateways, Plugins and the Interface connect over HTTPS plus one secure WebSocket.
  - The WebSocket carries connect (kind, Protocol version, ID, name), registration, reports, requests, replies, the heartbeat and the picture stream.
  - HTTPS carries login, the live-connection ticket, file upload and download, [Run history](core.md#history), job working results, tiles and terrain.

## Publishing

- The Protocol package and the CLIs are public packages on npm.
- Core and Interface images are public images on GitHub's container registry.
- The Core CLI is the npm package `@atlas-field-systems/core-cli`, run as `atlas-core`. Core's image is `ghcr.io/atlas-field-systems/atlas-core`.

## Specs and tickets

Specs and tickets are GitHub Issues in `atlas-core`. The docs stay the design record. Issues hold the build work.

One spec covers the whole build, in the order below. The first slice is its first milestone, and every later ticket waits on it and the check after it (see [Testing](#testing)).

## First slice

1. A fake Gateway registers one Asset and sends one Position.
2. Core writes it to the Run log.
3. A second connection, standing in for the Interface, gets the full picture, then the change.

It runs as an open Run (see [Run](protocol.md#run)) and includes the version check. No login, no Tasks. Core starts straight from the repo with an open Run flag, with no Core CLI.

## Order after the first slice

1. All Asset reports and access to current and past Run history
2. Contact and heartbeat
3. Tasks and Cancel
4. Login and roles, with the Core CLI's first Admin and password reset
5. Observations and regions, with the terrain provider setting and terrain lookup
6. Geo features and files
7. Plugins and jobs, with the Core CLI's Plugin install
8. Map data: tiles, the operating area and its offline download
9. Core CLI setup: Docker, certificates and starting Core

## Map data adapters

Core gets map tiles and terrain through adapters: one folder per service, named after it, such as `openfreemap/` and `mapterhorn/`. An adapter fetches and downloads from its service and converts what it gets into the standard form Core stores and serves (see [Map data](protocol.md#map-data)). Anything specific to one service, such as download limits, stays in its adapter. A new provider, or a new kind of map data later, means a new adapter.

- **OpenFreeMap**: downloads an area in batches of at most 3,000 tiles, one after another, with no Admin step between them. OpenFreeMap has agreed to Core caching its tiles and downloading areas this way.
- **Mapterhorn**: uses Mapterhorn at full detail. Where Mapterhorn has no regional source, its heights are Copernicus GLO-30, measured from EGM2008, and the adapter converts them to EGM96 with NGA's published geoid grids. Where a regional source exists (Mapterhorn lists each source's area), the heights come from a national survey whose sea-level reference Mapterhorn doesn't record, so they pass through unchanged, usually within a meter or two of EGM96. One test compares a sample of flat, open spots with NASADEM, which uses EGM96, to catch heights that are far off.

## Testing

- Core tests run the real Core and connect fake Gateways and fake Interfaces over real connections.
- Connect an Interface after a rover has moved. Check that its trail includes the earlier Positions. Start a new Run and check that the old trail is still available without adding the rover to the live picture.
- Never fake Core in a Core test.
- Protocol rules get unit tests in the Protocol package.
- Tests control time when waiting isn't the point. One test checks the real contact timeout.
- Tests run in parallel.
- Right after the first slice, one check proves the whole path: the packed Protocol package installs and loads, and a Gateway connects to Core from another network.
