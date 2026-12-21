# Interface and Core

How the Interface and Core work together. Screens and internals live in the Interface repo.

## Login

- The Interface uses no API key. The person signs in with a username and password. Core returns a session and the person's role.
- A session ends on logout, a password change or a Core restart, or when an Admin changes that person's account (see [Accounts](core.md#accounts)). No timer.
- The browser keeps the session, so a reload stays signed in. One account can be signed in on several devices at once.
- Every Interface request needs a signed-in person. An open Run skips login.
- Who a person is stays in Core, the Interface and Plugins. Core strips usernames from everything it sends to Gateways.

## What flows each way

- **Interface to Core**: Task requests, cancels and reordering, settings, Plugin jobs, geo features, file uploads, admin actions. The Interface does not send Observations for now.
- **Core to Interface**: the live shared picture, [history from current and past Runs](core.md#history), job results, map data and files.

Operators and Admins get the same whole picture. Admins have extra management actions. The Interface hides old and finished things with filters and age fading. It pins files that have a location on the map and lists the rest.

Each person's own Interface settings, such as opening their jobs automatically, stay in their browser and don't follow them to another device.

The browser cannot attach a login to the live connection, so the Interface first gets a single-use ticket that lasts 30 seconds.

Requests are ordered per Asset. A slow request for one Asset never holds up another.

## Sending work

- People enter altitude as height above ground. Before sending the Command, the Task editor uses Core's terrain data to convert that height to [meters above sea level](protocol.md#position).
- **Do it now** requests cancellation of every unfinished Task for the Asset, including pending, queued and running Tasks. The Interface then sends the new Task without waiting for the Asset to reply. Core appends it to the wanted queue as usual. Each earlier Task shows [cancel requested](protocol.md#cancel) until the Asset reports its outcome.

## Refusals

When Core refuses a request, such as a Command the Asset does not support, it sends back the reason and creates no Task. The person sees the reason.

## Hosting

The Interface runs one of two ways:

- **Hosted**: the Interface is on Cloudflare Pages at atlasinterface.com. It connects straight to a Core that is reachable from the internet through a Cloudflare Tunnel, such as an always-on Core on a hosted machine, restarted between operations (see [Run](protocol.md#run)). The deployment is configured with that Core's address, so the person opens atlasinterface.com and logs in. Cloudflare provides the certificate. The owner sets up the Tunnel outside Atlas: no Atlas tool manages tunnels.
- **Local**: the Interface CLI runs the Interface in Docker beside Core, such as for a short offline deployment. The Interface CLI finds the Core running on the same machine and points the Interface at it. The person opens the Interface's local address and logs in. The Interface passes Core's traffic through under its own address, so the page and Core share one address. It uses the machine's certificate from the Core CLI, and each device trusts the local CA once in a guided setup step. See [Certificates](systems.md#certificates).

Browsers refuse the live connection without a trusted certificate, so there are no click-through warnings.

Core accepts requests only from atlasinterface.com and its own local Interface.

Interface pull requests get preview deployments on Cloudflare Pages, in an experimental mode: no login and no Core connection, just for looking at the UI. atlasinterface.com deploys when an Interface release is published, from its release tag, so it matches the latest released Core (see [Version check](protocol.md#version-check)). Merging to main does not deploy it.

## Losing the connection

Core sends the Interface a heartbeat every second. After 5 seconds of silence, the Interface keeps showing the last picture, marked stale, and blocks sending work. It retries every second. Once connected, it replaces everything with the fresh picture. After a Core restart, people sign in again.

If the Protocol versions differ, the Interface shows both and says which side to update: "Core uses Protocol X, this Interface uses Y. Update the Interface." or "... Update Core." It keeps retrying, so it connects by itself after the update.
