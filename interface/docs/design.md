# Atlas Interface blueprint

Watch the field, direct Assets and explore on one continuous map. With Core running, you can inspect terrain or follow aircraft and ships even without hardware of your own. The Interface targets desktop and laptop browsers with a keyboard and a mouse or trackpad.

## Joining a Run in progress

1. Open Atlas, sign in and open the map. A rover is already partway around its course. The map shows its latest Position and the rest of the field.
2. Select the rover in **Assets**. Its details slide over the list, in the same space. The map highlights the rover and draws its trail from the start of the Run, including the stretch you missed.
3. Pick a point on the trail. Inspect the rover's state and the Task it was running at that instant. The whole map stays live, including the rover.
4. Pull the rover panel out and select a drone. The sidebar now follows the drone while the rover panel keeps updating. Selecting either Asset leaves the map where you put it. Choose **Follow** to keep a moving Asset centered.
5. With the drone selected, right-click a destination, choose **Move here**, review the height and confirm. The new Task appears as pending in the wanted queue. Another operator can open the activity entry to see who sent it and where the drone is going.

## The workspace

Atlas opens on a home screen with the live map, the state of the System and every Asset. The map, the System and each Asset open from there as full screens. The System screen is a live diagram of Core and everything connected to it. An Asset's screen gives about a quarter to a map that follows it and the rest to its Commands, readings, Tasks and history over the Run. Going from one screen to another, everything both of them show slides to its new place.

On the map screen, a narrow icon strip opens one sidebar on the left. It has a menu for Assets, Observations, Tracks, Geo features, Activity and the map's layers. Opening something in a menu slides it over the list. Clicking something on the map opens its details over the menu that is showing. Every local time follows the time zone at the middle of the map, with UTC beside the clock. Use [Anduril Lattice](https://www.anduril.com/news/anduril-s-lattice-showcased-in-u-s-central-command-s-desert-guardian-1-0) as a visual reference for compact dark panels, dense information and restrained color.

The workspace owns one active selection. Every sidebar panel can be pulled out, moved, resized, floated or docked to a screen edge. Each feature decides whether multiple copies make sense. Two Assets lists can have different filters. Settings needs one panel.

### Asset details and controls

Use the [Asset description](../../protocol/README.md#asset-description) to select the views and controls built into the Interface. Two rovers can have different panels. Each supported capability has its own presentation or control.

- Show each Report with its measurement time, units where applicable and access to its history. A Position draws a trail, Battery shows charge and Camera shows coverage. Keep the last report time visible independently of contact.
- Show the inputs and operating limits for each supported Command. Use current availability to suggest actions. Operators can still submit a supported Command when it is absent from that list.
- For `pause`, show the requested and applied values. Show **Awaiting Asset** while they differ or a queue change awaits confirmation.

Local presentation preferences change how values appear while preserving [Protocol units](../../protocol/README.md#units-and-coordinates) in shared data. [Plugin Jobs](#plugin-jobs) and [Gateway management](#inspecting-and-managing-gateways) keep their own forms built from descriptions supplied by those systems.

### Reading the map

[Ridgeline](https://github.com/the-Drunken-coder/Ridgeline) renders 3D terrain, provides geographic tools and reports map interactions to the workspace. The Interface treats real and simulated Assets alike. Plugins and the Simulator are built separately.

- Airborne Assets appear at their reported altitude above sea level. Lines to the ground are optional.
- Use **MIL-STD-2525D/E** symbols. Use an Asset’s `sidc` when supplied, otherwise its type. Use Observation `kind` for sightings. Respect reported affiliation, defaulting to friendly for Assets and unknown for Observations.
- For each Asset, independently toggle camera coverage on the terrain and numbered destinations connected in queue order. Planned stops look distinct from the trail of reported Positions.
- One symbol stands for each [Track](../../core/docs/core.md#tracks). The Observations behind it show when you select the Track, one of them or the Asset that made them. Observations without a Track show on their own.
- Operators hide Observations or show only those seen between two times. Older sightings never fade, and they stay in the shared picture. Filters also let you hide finished work. Files appear in a list.
- Search by coordinates in the first build. Place names need a later Core service.

### Finding actions

Press **Ctrl+K** or **Cmd+K** to find Assets or locations, open panels and run actions. Each built-in feature supplies its panels, map content and responses to selection. It defines each action once. Menus, shortcuts and the command palette use the same availability rules and behavior.

Right-click always offers general map tools, even with an Asset selected. Selection adds relevant actions. With nothing selected, only the general tools show. The exact menu items are still open.

| Selection | Map actions |
| --- | --- |
| Any | Ping a spot, measure distance or inspect terrain. |
| Asset | Suggest currently available Commands that take a location. **Move here** qualifies. **Takeoff** takes no location. |
| Observation | **Inspect history** opens the sighting's thread. Dispatching an Asset to investigate is outside this menu's scope. |

### What stays on this device

The browser restores map position, zoom, visible layers, open panels and layout. Preferences and private drawings stay on this device. Pings and measurements are private and disappear when the workspace closes.

Drawings start private. **Share** replaces the drawing with a Geo Feature owned by Core. Everyone sees subsequent edits.

## Connecting to Core

The [Atlas client library](../../core/docs/api.md#client-library) maintains one connection to Core per workspace. The client handles HTTPS, the secure WebSocket, message checks, replies and reconnection. It keeps one local picture for the workspace. All shared data comes through Core.

Panels watch the records they use. For example, the map watches the rover's current Position and the Task editor reads its queue. The Interface chooses how to display them. Core decides which Position is current and which Tasks the Asset has confirmed.

| When | What Core supplies |
| --- | --- |
| On connection | The complete current picture across all Gateways, including file details and Plugin Job status. |
| While connected | Core sends complete changed records together. The client updates its copy before notifying panels. Late reports can fill gaps in open trails. |
| On demand | Active Run history, file contents, detailed Plugin Job results, map tiles and terrain. Core stores and caches map data. |

A Run lasts until an Admin ends it, even if Core restarts. Core can start at boot and continues operating with no Interfaces connected. The Core status panel shows health, uptime, Run duration, connected systems, processing load and storage usage.

### Presence and permissions

Sign in with a username and password. Core supplies the session and role. The Interface uses a single-use ticket for the live connection and needs no API key. A browser reload keeps the session. The same account can sign in on several devices. Sign in again after logout, a password or account change, a Core restart or the start of a new normal Run.

Give each Interface a device name. Core tracks each connection separately. Operators can see the user, role, device, connection status and last contact. An Admin can disconnect one Interface while leaving the account enabled.

| Role | Access |
| --- | --- |
| Observer | Read everything an Operator can see, including active Run history, files and Plugin results. Use private tools. Cannot start work or change shared state. |
| Operator | Also send, reorder and cancel Tasks, pause or unpause Assets, run and cancel Plugin Jobs, upload files and edit shared Geo Features. |
| Admin | Also end the Run and manage accounts, API keys, map providers, the offline operating area, Interface connections and online Gateways. |

Several people can act at once. Core checks permissions and handles requests in arrival order. Nobody claims exclusive control. Operators can see who sent a Task, requested cancellation, changed configuration or edited a shared feature. Core keeps operator identities and administrative information out of Gateway data.

An **open Run** is for local testing. A banner marks it. Each Interface has Admin access without login. Core credits actions to the originating Interface.

Admins can turn **May command Assets** on or off for a Plugin. It defaults to off. In a normal Run, show it on the Plugin API key. In an open Run, show it on the registered Plugin for this Run. The Plugin keeps its ID and permission when it restarts in the same Run.

### Losing the connection

Answer each [Core heartbeat](../../core/docs/api.md#contact). After five seconds without one, mark the last picture visibly stale. Keep navigation, inspection of available data and private map tools usable. Block shared actions. Nothing is queued for later.

The client retries a lost network connection every second. Respect an Admin’s deliberate disconnection. On reconnecting within the same Run, replace the stale picture with Core's fresh one. Keep the map position, layout and open panels. Show the outage duration and missed activity count. Selecting the summary opens those events. When something failed meanwhile and is still wrong, the summary is an alarm that names it.

## Sending a Task

The compact Task editor has dedicated inputs for each Command. **Move here** fills in the destination from the map. From an Asset panel, pick the point in the editor. Review the destination on the map and adjust the inputs before confirming.

Enter height above ground. The editor uses Core's terrain height at the destination to send meters above sea level. A height of 50 m over terrain at 200 m gives a Command altitude of 250 m.

- **Queue** is the default. Core appends the Task to the wanted queue.
- **Do it now** sends one replacement request to Core. A refusal leaves all existing work in place. On acceptance, the new Task appears as pending alongside the cancellation outcomes or outstanding requests for the old work.

If Core refuses a Command, show the reason immediately and keep it with the refused Command on the Asset's history timeline. No Task is created. Otherwise, all Gateways see the Task, and only the registering Gateway relays it. Drag a waiting Task to change the order. A running Task stays first. Keep the confirmed queue visible while a new order awaits the Asset. Only the Asset confirms that it queued or started work.

While connected to Core, you can send work to an out-of-contact Asset. Mark its queue and unfinished work stale. A new Task stays pending without a timeout until contact returns, someone cancels it or the Run ends.

### Confirming cancellation

Show **Cancel requested** until there is a confirmed outcome. Pending status alone cannot tell you how far a Task travelled.

| Last handoff | What the Interface shows |
| --- | --- |
| Core knows it never sent the Task to the Gateway | **Cancelled** as soon as Core confirms it. |
| The Gateway received it and knows it never passed it to the Fieldlink | **Cancelled** when the Gateway drops it and confirms through Core. |
| The Task may already have reached the Fieldlink | **Cancel requested** until the Asset reports the outcome. |

The [Gateway blueprint](../../gateway/docs/gateway.md#cancelling-a-task) describes the handoff.

## Plugin Jobs

Each Plugin describes its Plugin Jobs, targets and inputs. **Plugin actions** groups matching Plugin Jobs in context menus. Selecting an area could offer **Monitor aircraft in this area**. The Interface builds forms and result views with standard Atlas controls. A new Plugin Job type needs no Plugin browser code or custom Interface release.

Shared Observations appear on everyone's map. Opening a Plugin Job fetches its detailed working results from Core and draws them on your map. Operators and Admins can save a result as a shared Geo Feature. Whether your Plugin Jobs open automatically is a local preference.

## Inspecting and managing Gateways

Select a Gateway by name to see its active Fieldlink, last contact with Core and registered Assets together. Show contact with Core separately from the Gateway's own health report. A connected Gateway can report an unavailable Fieldlink. The Gateway supplies diagnostics through Core, with measurements defined by its Fieldlink.

When a Gateway disconnects and several Assets lose contact, show one notification with the Gateway name, affected count and a link to those Assets. Each Asset still shows its own contact status on the map.

Admins can inspect and change settings on an online Gateway and its Fieldlink or request a restart of either. The Interface builds each panel from descriptions supplied through Core by the Gateway and its Fieldlink. The Gateway flags settings that require a restart. Warn before a disruptive change.

Core relays the request and never queues offline changes. Display the result the Gateway confirms. Core records the requester, change, time and outcome in the Run log. The Gateway owns its settings. Saved Gateways retain changes locally across Runs. Temporary Gateways keep them for their lifetime.

The remote panel shows which Fieldlink the Gateway uses. Each saved Gateway keeps the Fieldlink chosen during local setup. To use another Fieldlink, start a separate Gateway with the local Gateway CLI. Installation, Core's address, the Gateway API key and trusted certificates stay local.

## History, activity and notifications

Core alone stores and reconstructs the active Run's history. Opening a trail or Observation thread requests earlier data as needed. Joining a Run does not download its entire history.

- **History** combines requests, replies, reports and state changes on one timeline. Core reconstructs state at the selected instant. Late reports fill gaps at event time and retain receipt time without moving the live map backwards. A late Task report can fill in an earlier step without reopening a finished Task. Show contact, each report's age and each Asset's history catch-up separately.
- **Activity** is a shared chronological, filterable feed from that history, including events before you joined. It covers operator actions, Task changes, connections and configuration changes. Routine Positions and battery readings stay in history. Select an event to open its context and highlight its location when applicable.
- **Notifications** appear even when the relevant panel is closed. A compact alert leaves the map and sidebar in place. Open the related item now or from local notification history. Preferences and dismissals affect only this Interface. The shared feed stays intact.

**End Run** ends the Run for everyone. Only an Admin can use it. It first lists unfinished Tasks by Asset, with the option to cancel one or all of them. Each shows **Cancel requested** until its [outcome is confirmed](#confirming-cancellation). The Admin can end the Run at any point, even while an Asset may still be executing work. Only the active Run is available in the Interface. The next Run starts with fresh Asset registrations and empty live state, Tasks and reports. Accounts, Gateway credentials and downloaded maps carry over.

## Hosting and local administration

- **Hosted.** Open atlasinterface.com on Cloudflare Pages. The site connects to its configured Core through an owner-managed Cloudflare Tunnel. Publishing an Interface release deploys its tag. A merge alone leaves the site unchanged. Pull request previews show the UI without login or Core.
- **Local.** The Interface CLI runs the app in Docker beside Core and finds that Core automatically. Both share one browser address and the certificate prepared by the Core CLI. The Interface CLI guides each device through trusting the local certificate authority once. This works without internet access.

The Interface CLI installs, starts, stops and manually updates the local app. Each system has its own CLI. There is no central updater, background update check, automatic download or automatic restart. An exact Atlas API version match with Core is required. A mismatch blocks connection and shows both versions and which system to update. Restarting Core requires the local Core CLI. An Admin must explicitly [end the active Run](../../core/docs/core.md#between-runs) before updating Core or changing Run mode.

CLIs provide local administration and logs with human-readable and JSON output. They have no operator session, live or historical state queries or operational controls. Agents test operator behavior in the same browser Interface, using ordinary accounts when login is required.

### Diagnostic logs

The Interface writes its own diagnostic log with UTC timestamps to the millisecond. Use the same report ID as the Asset, Gateway and Core to trace a report through display. The ID serves logging only. Reading logs creates no Atlas session.

Core keeps each completed Run's read-only timestamped text log and uploaded files for debugging and evaluation. An administrator deletes archives manually. They never expire automatically.

See the [Core connection](../../core/docs/interface.md), [Plugin Jobs](../../core/docs/plugins.md#plugin-jobs), [Atlas API](../../core/docs/api.md) and [Atlas blueprint](../../core/docs/systems.md) for the agreements between systems.
