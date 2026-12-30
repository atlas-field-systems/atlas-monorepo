// Every camera move the page makes. MapLibre's own animations keep the ground height they started from, which swings a
// tilted map off its target and can end inside a mountain, so moves here carry the height along.
import type { Map } from "maplibre-gl";
import { metres, point, type Point } from "../geo";
import { menuOn, useUi } from "../ui";

const at = ({ latitude, longitude }: Point): [number, number] => [longitude, latitude];
type Spot = Point & { altitude?: number };
type Move = { center?: Point; height?: number; zoom?: number; pitch?: number; bearing?: number; padding?: { left?: number; right?: number; bottom?: number } };
const settle = (part: number) => 1 - (1 - part) ** 3;

/** How much of the map the panels cover on each side, in pixels. The map always fills the window, so a new screen only moves the panels. */
export function covered(ui = useUi.getState()) {
  const hole = document.querySelector<HTMLElement>(".hole"); // Where Home and an Asset's screen let the map show.
  if (hole) {
    const main = hole.offsetParent!;
    return { left: hole.offsetLeft, right: main.clientWidth - hole.offsetLeft - hole.offsetWidth, bottom: main.clientHeight - hole.offsetHeight };
  }
  const onMap = ui.screen === "map";
  return { left: (onMap ? 40 : 0) + (menuOn(ui) ? ui.width : 0), right: 0, bottom: onMap && ui.selected?.type === "asset" ? 116 : 0 };
}

export function cameraOf(map: Map) {
  const container = map.getContainer();
  const groundAt = (position: Point) => map.queryTerrainElevation(at(position)) ?? 0;
  /** The ground in the middle of what the panels leave free. */
  function middle({ left = 0, right = 0, bottom = 0 }: Partial<ReturnType<typeof covered>> = covered()) {
    return point(map.unproject([(left + container.clientWidth - right) / 2, (container.clientHeight - bottom) / 2]).toArray());
  }
  /** Meters from the camera to a point the map is centered on. */
  const away = (zoom: number, latitude: number) =>
    (1.5 * container.clientHeight * Math.cos((latitude * Math.PI) / 180) * 40_075_016) / (512 * 2 ** zoom);

  let frame = 0;
  let last = () => {};
  // While it follows something in the air, the map centers on that height instead of the ground below.
  let aloft = false;
  function stop() {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
    map.setCenterClampedToGround(!aloft);
  }
  /** Goes back to centering on the ground. The view itself stays where it is. */
  function land() {
    if (!aloft) return;
    if (held) return void map.once("moveend", land);
    aloft = false;
    const center = middle(map.getPadding());
    const elevation = groundAt(center);
    const zoom = map.getZoom(), down = Math.cos((map.getPitch() * Math.PI) / 180);
    const height = map.getCenterElevation() + away(zoom, map.getCenter().lat) * down;
    map.jumpTo({ center: at(center), zoom: Math.log2((away(0, center.latitude) * down) / (height - elevation)), elevation });
    map.setCenterClampedToGround(true);
  }
  let held = false;
  container.addEventListener("pointerdown", () => { held = true; stop(); }, true);
  for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => { held = false; }, true);
  container.addEventListener("wheel", stop, { capture: true, passive: true });

  const read = () => ({ center: point(map.getCenter().toArray()), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), height: map.getCenterElevation(), padding: map.getPadding() });
  let origin: ReturnType<typeof read> | undefined;
  /** Turns, tilts and zooms around the middle of what you see unless it is given somewhere to go. */
  function ease(to: Move, duration = 600, curve = settle) {
    stop();
    const start = origin ?? read();
    const center = to.center ?? (useUi.getState().follow ? start.center : middle());
    const { zoom = map.getZoom(), pitch = map.getPitch(), bearing = map.getBearing(), padding = covered() } = to;
    const height = to.height ?? (aloft ? start.height : groundAt(center));
    const turn = ((bearing - start.bearing + 540) % 360) - 180;
    const reach = zoom > start.zoom ? Math.min(2, 2 ** (zoom - start.zoom)) : Math.max(0.5, 2 ** (zoom - start.zoom));
    const began = performance.now();
    map.setCenterClampedToGround(false);
    function step(now: number) {
      const part = duration ? Math.min(1, Math.max(0, now - began) / duration) : 1;
      const k = curve(part);
      const mix = (from: number, to: number, by = k) => from + (to - from) * by;
      const near = k * reach ** (1 - k); // Zooming in, most of the way sideways comes first.
      frame = part < 1 ? requestAnimationFrame(step) : 0;
      map.jumpTo({
        center: [mix(start.center.longitude, center.longitude, near), mix(start.center.latitude, center.latitude, near)],
        zoom: mix(start.zoom, zoom), pitch: mix(start.pitch, pitch), bearing: start.bearing + turn * k, elevation: mix(start.height, height),
        padding: { left: mix(start.padding.left ?? 0, padding.left ?? 0), right: mix(start.padding.right ?? 0, padding.right ?? 0), bottom: mix(start.padding.bottom ?? 0, padding.bottom ?? 0) },
      });
      if (!frame) map.setCenterClampedToGround(!aloft);
    }
    last = () => step(Infinity);
    step(began);
  }
  /** Turns the move it is making into a move to somewhere else, worked out from where this one would have ended. */
  function redirect(go: () => void) {
    if (!frame) return go();
    origin = read();
    cancelAnimationFrame(frame);
    last();
    go();
    origin = undefined;
  }

  function look(position: Spot, duration = 600, zoom = map.getZoom()) {
    // On a tilted map something high up is drawn far above its spot, so stay far enough out to see it.
    const height = position.altitude === undefined ? 0 : position.altitude - groundAt(position);
    const rise = height * Math.sin((map.getPitch() * Math.PI) / 180);
    const limit = rise > 0 && !aloft ? Math.log2((0.12 * away(0, position.latitude)) / rise) : Infinity;
    ease({ center: position, zoom: Math.min(zoom, limit) }, duration);
  }
  /** MapLibre only draws something in the air while the ground below it is in view. This is as close as that allows. */
  function closest(position: Spot, degrees = map.getPitch()) {
    if (position.altitude === undefined) return Infinity;
    const above = position.altitude - groundAt(position), room = (container.clientHeight - covered().bottom) / 2 - 30, pitch = (degrees * Math.PI) / 180;
    const nearest = (1.5 * container.clientHeight * above * Math.sin(pitch)) / room - above * Math.cos(pitch);
    return nearest > 0 ? Math.log2(away(0, position.latitude) / nearest) : Infinity;
  }
  /** Goes to an Asset to follow it from there. */
  function join(position: Spot, { zoom, pitch }: { zoom: number; pitch: number }, duration: number, curve: typeof settle) {
    aloft = position.altitude !== undefined;
    ease({ center: position, height: position.altitude, zoom: Math.min(zoom, closest(position, pitch)), pitch, bearing: 0 }, duration, curve);
  }
  /** Moves part of the way to a followed Asset. Says whether there is still a way to go. */
  function chase(position: Spot) {
    if (held) return true; // Moving now would turn the drag under the pointer into a click.
    const center = map.getCenter(), padding = map.getPadding(), wanted = covered(), height = map.getCenterElevation();
    aloft = position.altitude !== undefined;
    map.setCenterClampedToGround(!aloft);
    const step = (from: number, to: number) => from + (to - from) * 0.3;
    const zoom = map.getZoom(), limit = closest(position);
    map.jumpTo({
      center: [step(center.lng, position.longitude), step(center.lat, position.latitude)],
      padding: { left: step(padding.left ?? 0, wanted.left), right: step(padding.right ?? 0, wanted.right), bottom: step(padding.bottom ?? 0, wanted.bottom) },
      ...(zoom > limit && { zoom: step(zoom, limit) }),
      ...(position.altitude !== undefined && { elevation: step(height, position.altitude) }),
    });
    const rest = metres(point([center.lng, center.lat]), position) + Math.abs((position.altitude ?? height) - height);
    return rest > away(zoom, center.lat) / 1000 || zoom > limit + 0.01;
  }
  /** Slides the map just enough that the sidebar and timeline do not open over what was clicked. */
  function uncover({ x, y }: { x: number; y: number }) {
    const { left, bottom } = covered();
    const right = Math.max(0, left + 60 - x), up = Math.max(0, y - (container.clientHeight - bottom - 60));
    if (!right && !up) return;
    const center = map.project(map.getCenter());
    ease({ center: point(map.unproject([center.x - right, center.y + up]).toArray()), padding: map.getPadding() }, 280);
  }
  const zoom = (by: number) => ease({ zoom: Math.round(map.getZoom()) + by }, 300);
  /** Shows all of these at once. */
  function show(spots: Spot[], level = false, duration = 700, curve = settle) {
    const lng = spots.map(p => p.longitude), lat = spots.map(p => p.latitude);
    const [west, south, east, north] = [Math.min(...lng), Math.min(...lat), Math.max(...lng), Math.max(...lat)];
    const center = { latitude: (south + north) / 2, longitude: (west + east) / 2 };
    const { left, right, bottom } = covered();
    const [aside, above] = useUi.getState().screen === "map" ? [200, 220] : [130, 110]; // Room for the symbols and names at the edges.
    const width = container.clientWidth - left - right - aside, height = container.clientHeight - bottom - above;
    const bearing = level ? 0 : map.getBearing(), turn = (bearing * Math.PI) / 180;
    // Half the size of everything in meters, measured along the screen.
    const half = spots.map(p => {
      const e = (p.longitude - center.longitude) * 111_320 * Math.cos((center.latitude * Math.PI) / 180), n = (p.latitude - center.latitude) * 111_320;
      return [Math.abs(e * Math.cos(turn) - n * Math.sin(turn)), Math.abs(e * Math.sin(turn) + n * Math.cos(turn))];
    });
    const perPixel = Math.max(Math.max(...half.map(h => h[0])) * 2 / width, Math.max(...half.map(h => h[1])) * 2 / height);
    const fits = Math.min(15, Math.log2(away(0, center.latitude) / (1.5 * container.clientHeight * perPixel)));
    // Whatever stands above the ground is closer to the camera and looks bigger, so step back by as much.
    const rise = Math.max(0, Math.max(...spots.map(p => p.altitude ?? 0)) - groundAt(center));
    const distance = away(fits, center.latitude);
    ease({ center, zoom: fits - Math.log2((distance + rise) / distance), bearing, ...(level && { pitch: 0 }) }, duration, curve);
  }
  return { stop, redirect, ease, look, land, join, chase, uncover, zoom, show, moving: () => frame > 0 };
}
