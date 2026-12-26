# Interface and Core

The [Interface blueprint](../../interface/docs/design.md) describes the workspace. Core owns shared state, history, permissions and connection status.

## Login

People sign in with a username and password. Core supplies a session and [role](core.md#roles). The browser keeps the session across reloads and uses a single-use ticket valid for 30 seconds to open its live connection. There is no Interface API key. Every request in a normal Run requires a signed-in person.

An account can have several devices signed in. Sessions have no timer. Logout ends the session. Password or account changes end the user's sessions. Restarting Core ends all sessions. An Admin can disconnect a single Interface without disabling its account or disturbing other devices. An administrative disconnect is intentional. Automatic reconnection applies to network outages.

Core tracks each connected Interface by device name, signed-in user, role, contact status and last contact. Device names are configurable. Operators can see who is connected. For a local [open Run](api.md#run), show a banner and attribute actions to the originating Interface.

## What flows each way

- The [Atlas client library](api.md#client-library) keeps one [shared picture](core.md#shared-picture) per workspace. Core supplies the initial records and their replacements. All roles see the same operational information. Core also supplies presence and status, including Core health, uptime, Run duration, connected systems, processing load and storage use.
- Each Interface requests history, activity, map data, files and Plugin Job results as needed. The [activity feed](core.md#activity-feed) identifies who requested work, cancelled it, changed settings or edited a shared feature.
- Core accepts authorized actions from multiple Interfaces in arrival order. No operator holds exclusive control. Unrelated Assets can progress independently. The Interface can submit Tasks, queue changes, settings, Plugin Jobs, shared features, uploads and Admin requests. It does not supply Observations.
- Admins can [manage online Gateways](gateway.md#remote-management) through Core. Operators can see which Assets share a disconnected Gateway. One notification links to all affected Assets.

Private drawings, panels, map preferences and notification choices stay on the device. Dismissals leave other Interfaces and the shared feed unchanged.

## Sending work

Use the [Asset's description](../../protocol/README.md#asset-description) to select dedicated controls and show limits. Core [checks each request](core.md#asset-requests).

- People enter altitude as height above ground. The Task editor uses Core's terrain data to convert to [meters above sea level](../../protocol/README.md#units-and-coordinates).
- Queue a Task by default. An online Interface can send work for an offline Asset. Core holds the Task pending within this Run.
- [**Do it now**](core.md#do-it-now) sends one replacement request. A refusal leaves all existing work intact. On acceptance, show the new Task as pending and each outstanding cancellation as **Cancel requested** until [confirmed](core.md#cancellation).

## Refusals

When Core refuses a request, show the reason immediately. For a refused Command, also show the reason alongside the Command in the Asset's [history](core.md#history). Core creates no Task.

## Hosting

The Interface runs one of two ways:

- The **hosted Interface** runs on Cloudflare Pages at atlasinterface.com. It connects straight to a Core that is reachable from the internet through a Cloudflare Tunnel, such as an always-on Core on a hosted machine. An Admin [ends the Run](core.md#between-runs) between operations. The deployment is configured with that Core's address, so the person opens atlasinterface.com and logs in. Cloudflare provides the certificate. The owner sets up and manages the Tunnel outside Atlas.
- **Local**: the Interface CLI runs the Interface in Docker beside Core, such as for a short offline deployment. The Interface CLI finds the Core running on the same machine and points the Interface at it. The person opens the Interface's local address and logs in. The Interface passes Core's traffic through under its own address, so the page and Core share one address. It uses the machine's certificate from the Core CLI, and each device trusts the local CA once in a guided setup step. See [Certificates](systems.md#certificates).

Browsers refuse the live connection without a trusted certificate, so there are no click-through warnings.

Core accepts requests only from atlasinterface.com and its own local Interface.

Interface pull requests get visual previews on Cloudflare Pages without login or a Core connection. Publishing an Interface release deploys its tag to atlasinterface.com. A merge alone leaves the site unchanged.

## Losing the connection

The Interface answers each [Core heartbeat](api.md#contact). After five seconds of silence, the Interface marks the last picture stale. Allow navigation, local inspection and private tools. Disable all shared actions and queue nothing for later.

Retry every second after a network loss. On reconnection to the same Run, replace the stale picture with a complete snapshot, retaining map position, panels and layout. Show the duration and number of missed activity events with a link to those events. In normal mode a Core restart or a new Run requires a fresh login.

An [API version mismatch](api.md#version-check) blocks the connection. Show both versions and which system needs updating. Retry the connection automatically. Updates themselves are manual.
