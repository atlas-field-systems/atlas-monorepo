# Interface style guide

What the owner likes and dislikes, learned page by page. Read it before you build a page. Change an old rule before you add a second one about the same thing.

## Overall

- Look to Anduril Lattice: compact dark panels, dense information, restrained color.
- Pack in information.
- Keep words to a minimum.
- Make the hierarchy obvious from structure. A heading sits right on top of the things it names.
- Keep the look of the map: how Assets appear on it, and the 3D tilt.
- Keep the size and coloring of the icon strip, and the look of notifications.
- What someone missed waits until they deal with it. If something failed, it is solid red, flashes as it arrives and names what failed. A routine one stays quiet.

## Screens

- Atlas opens on a home screen. The map, the System and Files are screens of their own, opened from there. The map's icon strip only holds what belongs to the map.
- On the Files screen the list stays in the sidebar and the open file fills the rest. Images, text and CSV show there. Anything else downloads.
- An Asset can fill the screen. The map takes about a quarter and follows it, and the rest shows everything known about it.

## Menus

- Every menu opens on the left, in the sidebar. Never open a second panel on the right. Dragging the sidebar's edge changes its width.
- Opening an item slides it over the list it came from, in the same space.
- Clicking something on the map opens its details. Clicking a line in Activity only highlights it.
- Show items as tabs that carry information, like T3 Code's thread tabs. No thin one-line rows.
- Put a full-width search bar at the top of a list. No small filter box. Other filters sit right under it.
- A right-click offers actions for the selection only. With nothing selected, show just the general tools.

## Map

- One symbol per real thing. Selecting a Track shows every report it was built from. Its sightings also show when you select one of them or the Asset that made them.
- Never fade old things on the map. Lists show their age, and a time filter hides them.
- Strong color means friend or foe. Drawn areas are a little quieter.
- Draw what the sensor really knows. A camera's direction is a four-sided beam through the air, and the box where it meets the ground is where the thing is.
- A 3D shape keeps its shape at every zoom and reaches the ground.

## Commands

- Send on one click. Ask first only when it can't be undone, like Land.

## Top bar

- Show what needs a warning, the connection and the time. Local time is the time where the map is, never the computer's.
- No counts and no running timers.

## Details

- Give every icon a tooltip that names it.

## Avoid

- Decorative cards.
- Pills.
- Light-gray subtitles under section headings.

## Motion

- Never just swap one page for another. A detail both pages show, like the map, an Asset's name or its speed, slides from its old place to its new one, and the page rearranges around it. That way a page you have never seen explains itself. Name shared details with `shared()` in `src/moves.ts`.
- Never make a click wait for a movement. The new page works at once.
- Nothing moves when idle.
