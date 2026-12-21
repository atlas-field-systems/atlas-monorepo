# Atlas Interface design

One continuous map supports three everyday uses.

- **Watch the field.** Check where three drones and a rover are, what they're doing and which ones need attention.
- **Direct an operation.** Select a drone, pick a destination and send it a Task while keeping the rest of the field in view.
- **Explore.** Follow aircraft and ships from home or inspect terrain, even with no hardware of your own running.

All three require Core. The Interface targets desktop and laptop browsers with a keyboard and a mouse or trackpad.

## The everyday workspace

Most of the time, you work with the map and one sidebar. Keep the narrow strip of icons from earlier Atlas interfaces. Selecting an icon opens its panel beside the strip. Use [Anduril Lattice](https://www.anduril.com/news/anduril-s-lattice-showcased-in-u-s-central-command-s-desert-guardian-1-0) as a visual reference for compact dark panels, dense information and restrained use of color.

Select Drone A on the map or in the Assets list. The sidebar shows its details, the map highlights it and relevant actions apply to it. The map stays where you left it. Choose **Follow** to keep the drone centered as it moves.

Select Drone B and the sidebar switches to B. To watch both, pull A's panel out first. It keeps showing A while the workspace's single active selection changes to B.

Every sidebar menu opens as a panel you can pull out, move, resize, float or dock to a screen edge. Features decide when multiple copies make sense. You might keep two differently filtered Assets lists open, but only need one Settings panel.

## Reading the map

Explore terrain in 3D with Ridgeline. Airborne Assets appear at their reported altitude. You can turn the lines from aircraft to the ground on or off.

For each Asset, you can independently show its camera coverage on the terrain and its numbered destinations connected in queue order. The map distinguishes planned stops from the trail of reported Positions.

The first build supports coordinate search. Looking up places by name would need a Core service and comes later. The Interface supports Plugin jobs and treats real and simulated Assets alike. Plugins and the Simulator have their own builds.

## Finding and using actions

Press **Ctrl+K** or **Cmd+K** to find Assets or locations, open panels and run actions. The command palette, menus and keyboard shortcuts use the same rules for when an action is available and what it does.

Right-clicking the map always offers general map tools. The current selection adds actions. You can measure a distance while keeping a drone selected.

These examples illustrate the rules. The exact menu items are still open.

| Selection | Example actions |
| --- | --- |
| Nothing | Ping this spot, measure distance, inspect terrain |
| Asset | Add Commands the Asset currently accepts that take a location. **Move here** qualifies. **Takeoff** takes no location. |
| Observation | Add **Inspect history**. Choosing and dispatching an Asset to investigate is outside the current scope. |

## Sending a Task

Every Command uses the same Task editor. Each Command supplies its own inputs.

1. Choose **Move here** on the map to fill in the destination, or start from the Asset panel and pick a point.
2. Review the destination on the map and adjust the inputs in a compact panel. Enter altitude as height above ground. The editor uses Core's terrain data to convert that height to meters above sea level before sending. For example, 50 m above ground at a destination 200 m above sea level gives a Command altitude of 250 m.
3. Leave **Queue** selected to add the Task to the queue. Choose **Do it now** to request cancellation of every unfinished Task for this Asset, including pending, queued and running Tasks.
4. Confirm to send. For **Do it now**, the Interface sends the cancellation requests first, then sends the new Task without waiting for the Asset to reply.

Core adds the new Task to the end of the queue. Each earlier Task stays visible as **Cancel requested** until the Asset reports its outcome. Only the Asset can confirm it stopped.

The Interface shows the reason if Core refuses a request.

## What stays on this device

| Item | What happens when you reopen Atlas |
| --- | --- |
| Workspace | This browser restores map position, zoom, visible layers, open panels and their layout. Core supplies the current live picture. |
| Private drawings | They reappear on this device. Other Interfaces cannot see them. |
| Temporary pings and measurements | They disappear. A ping is a private reminder of a spot on the map. Other operators never see it. |

Drawings start private. Choose **Share** to turn a drawing into a Geo Feature owned by Core. The shared feature replaces the private drawing on your map. Everyone sees subsequent edits.

## Staying informed

Features report important events even when their panels are closed. If a drone loses contact while you're inspecting a ship, a compact notification appears. Your map and sidebar stay put. Click the notification now or find it in notification history later to open the relevant Asset, job or event.

## Reviewing a Run

Select a rover to see its full trail on the map, including Positions reported before you opened Atlas. Inspect its Task changes alongside the trail to see what it was doing. You can also inspect an Observation thread to follow a sighting over time.

Choose a past Run to review the history of the shared picture for that operation. [Core supplies the history](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/core.md#history). Reviewing it leaves the live operation running.

## Architecture

Core owns the shared facts and operations. The Interface owns how people see and act on them.

| Part | Responsibility |
| --- | --- |
| Core connection | Maintain one live connection and one shared picture per workspace. Apply updates through the Atlas Protocol package and handle requests for all features. |
| [Ridgeline](https://github.com/the-Drunken-coder/Ridgeline) | Render the map using tiles and terrain from Core. Provide geographic tools and report map interactions to the Interface. |
| Workspace | Host the map and panels. Manage navigation, layout, active selection, local preferences and private drawings. |
| Action system | Make each action available through the appropriate menus, shortcuts and command palette. |
| Built-in features | Supply their own panels, map content, actions and responses to selection. |
| Notifications | Present events consistently and keep a history that links back to the relevant item. |
| Plugin integration | Build job forms, actions and result views from Plugin descriptions and data using standard Atlas controls. |

### Adding a feature

The Assets feature supplies the list, detail panels, map symbols and actions. It defines each action once, including when it applies. The workspace handles opening and docking panels, and the action system exposes the action wherever it belongs. A new feature can use those same services without changing how other features work.

### Adding a Plugin

A Plugin describes the jobs it offers, what each job acts on and which inputs it needs. Atlas groups matching jobs under **Plugin actions** in context menus. For example, selecting an area could offer **Monitor aircraft in this area** when a suitable Plugin is running.

The Interface builds the form and displays results. Plugins can add jobs without supplying browser code or requiring a custom Interface release.

For the agreements between systems, see Core's docs on [Interface behavior](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/interface.md), [Plugin jobs](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/plugins.md#jobs) and the [Atlas Protocol](https://github.com/atlas-field-systems/atlas-core/blob/main/docs/protocol.md).
