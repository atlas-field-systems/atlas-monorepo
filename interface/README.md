# Atlas Interface

Atlas Interface is a desktop browser workspace for watching the field, directing Assets and exploring live activity on one continuous map. It connects to Atlas Core and shows the active Run.

This folder contains the browser app, its blueprint and the blueprint for the Interface CLI for local administration and logs.

## Run it

```sh
npm run up    # build, then start Core, two Gateways, a small moving fleet and the page
npm run down  # stop all of it
npm test      # check an open trail against its own Core, in Chrome
```

`up` prints the address. It works on any device signed in to the same Tailscale network. After a change to the page, `npm run build` and a browser reload are enough. Open `/drop` at that address to take Core away from your computer for 20 seconds. Everyone else stays connected. With `/drop?fail`, a Task also fails meanwhile. The fleet lives in [`dev/`](dev) and reports through the real Gateway, so the page never sees made-up data. Its roads come from [OpenStreetMap](https://www.openstreetmap.org/copyright).

## Read more

- Follow the [style guide](docs/style-guide.md) for every page. It collects what the owner likes and dislikes.
- Read the [Interface blueprint](docs/design.md) for the operator experience and how the workspace fits together.
- See the [Atlas Protocol](../protocol/README.md) for what each Asset control and Report means.
- See the [Atlas blueprint](../core/docs/systems.md) for responsibilities across systems.
