import type { GeoJSONSource } from "maplibre-gl";
import { desk, openTrail, useMotion, usePicture, useTrails, type Asset, type Fix } from "../core";
import { clock, speed } from "../format";
import { lngLat, metres, type Point } from "../geo";
import { legsOf } from "../legs";
import { useUi } from "../ui";
import { confirmedQueue, orderOf, tasksIn } from "../work";
import { byField, coalesce, lineOf, marker, round, shifted, type Group, type Layers, type Line, type Marker, type SymbolIcon } from "./layers";
import { assetSymbol, colors } from "./symbols";

/** A trail in up to sixty pieces that get brighter towards now. One line of ten hours of driving is over the length MapLibre says it can draw. */
function trailOf(trail: Fix[]) {
  const each = Math.max(1, Math.ceil((trail.length - 1) / 60)), pieces: Line[] = [];
  for (let start = 0; start < trail.length - 1; start += each) pieces.push({ ...lineOf(trail.slice(start, start + each + 1)), properties: { part: Math.min(1, (start + each) / (trail.length - 1)) } });
  return pieces;
}

export function fixAt(trail: Fix[], time: number) {
  let low = 0, high = trail.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (trail[middle]!.time <= time) low = middle;
    else high = middle - 1;
  }
  return trail[low];
}
/** The closest fix, taking the latest pass where a road was driven more than once. */
function nearest(trail: Fix[], point: Point) {
  const closest = trail.reduce((least, f) => Math.min(least, metres(f, point)), Infinity);
  return trail.findLast(f => metres(f, point) <= closest + 6)!;
}

type Symbols = { stops: Group; ghost: Group; stop: (number: number, confirmed: boolean) => string; symbol: SymbolIcon };
export function openSelection({ map, flat, sources, fill }: Layers, { stops, ghost, stop, symbol }: Symbols, visible: () => boolean, repaint: () => void) {
  const put = sources("trail", "tail", "plan", "draft");
  map.addLayer({ id: "trail-case", type: "line", source: "trail", layout: round, paint: { "line-color": "#07090a", "line-width": 5.5, "line-opacity": 0.55 } }, flat);
  map.addLayer({
    id: "trail", type: "line", source: "trail", layout: round,
    paint: { "line-width": 2.5, "line-color": ["interpolate", ["linear"], ["get", "part"], 0, "#2f5866", 0.6, "#4f9ab3", 1, colors.friendly] },
  }, flat);
  map.addLayer({ id: "tail", type: "line", source: "tail", layout: round, paint: { "line-width": 2.5, "line-color": colors.friendly } }, flat);
  map.addLayer({ id: "trail-reach", type: "line", source: "trail", paint: { "line-width": 22, "line-opacity": 0 } }, flat);
  map.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": "#e8ecec", "line-width": 1.5, "line-dasharray": [4, 3] } }, flat);
  map.addLayer({ id: "draft", type: "line", source: "draft", paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [1.5, 2] } }, flat);

  // Where the lines meet the selected Asset. Changing a line draws all of the ground again, so they follow in steps of
  // eight pixels, which stay hidden under the symbol.
  let reached: Point & { id: string } | undefined;
  function advance(asset: Asset, position: Point, half: number) {
    const trail = useTrails.getState()[asset.id];
    if (reached?.id !== asset.id || shifted(position, reached, 16 * half)) {
      reached = { ...position, id: asset.id };
      route(asset);
    }
    if (trail?.length) put("tail", lineOf([trail.at(-2) ?? position, reached]));
  }

  function route(asset?: Asset) {
    const { draft } = useUi.getState();
    const queue = asset ? tasksIn(orderOf(asset)) : [];
    const confirmed = asset && confirmedQueue(asset);
    const marks: Marker[] = [];
    queue.forEach(({ id, action }, i) => {
      if (action.command === "move-to")
        marks.push(marker("stop/" + id, action.position, { name: id, icon: stop(i + 1, confirmed?.[i] === id) }));
    });
    if (draft) marks.push(marker("draft", draft, { name: "Draft", icon: "target" }));
    fill(stops, marks);
    if (!asset || reached?.id !== asset.id) return;
    const { start, legs, end } = legsOf(asset, queue, useMotion.getState()[asset.id]?.last, reached);
    const paths: Point[][] = start ? [[start]] : [];
    for (const { from, to } of legs) {
      if (!to) continue;
      if (from) paths.at(-1)!.push(to);
      else paths.push([to]);
    }
    put("plan", ...paths.filter(path => path.length > 1).map(lineOf));
    put("draft", ...(draft && end ? [lineOf([end, draft])] : []));
  }

  let laid: Fix[] | undefined;
  function selection() {
    if (!visible()) return;
    const { selected, at: instant } = useUi.getState();
    const asset = selected?.type === "asset" ? desk.asset(selected.id) : undefined;
    const trail = asset && useTrails.getState()[asset.id];
    if (asset) openTrail(asset.id);
    if (trail !== laid) void map.getSource<GeoJSONSource>("trail")!.setData({ type: "FeatureCollection", features: trail ? trailOf(trail.slice(0, -1)) : [] });
    laid = trail;
    if (!asset) for (const id of ["tail", "plan", "draft"] as const) put(id);
    route(asset);

    const then = instant !== undefined && trail && fixAt(trail, instant);
    fill(ghost, asset && then ? [marker("ghost", then, {
      name: "Then", icon: symbol(assetSymbol(asset).sidc, "ghost"), label: clock(instant),
    }, then.altitude)] : []);
    repaint();
  }

  const later = coalesce(selection);
  useTrails.subscribe((now, old) => {
    const { selected } = useUi.getState();
    if (selected && now[selected.id] !== old[selected.id]) later();
  });
  usePicture.subscribe(p => p.run, () => { reached = undefined; });
  usePicture.subscribe(p => [p.assets, p.tasks], later, byField);
  useUi.subscribe(u => [u.selected, u.at, u.draft, u.layers.cameras], selection, byField);
  useUi.subscribe(ui => ui.order, later);

  // The trail answers the pointer. Hover reads it, a click pins that moment.
  const tip = document.createElement("div");
  tip.className = "trail-tip";
  tip.hidden = true;
  map.getContainer().append(tip);
  function onTrail(event: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } }) {
    const { selected, picking, tool } = useUi.getState();
    const trail = selected?.type === "asset" && !picking && !tool && useTrails.getState()[selected.id];
    if (!trail || !map.queryRenderedFeatures([event.point.x, event.point.y], { layers: ["trail-reach"] }).length) return;
    return nearest(trail, { latitude: event.lngLat.lat, longitude: event.lngLat.lng });
  }
  map.on("mousemove", event => {
    const fix = onTrail(event);
    tip.hidden = !fix;
    if (!fix) return;
    const { x, y } = map.project(lngLat(fix));
    tip.style.transform = `translate(${x}px, ${y}px)`;
    tip.dataset.text = clock(fix.time) + "   " + speed(fix.speed);
  });
  map.on("mouseout", () => { tip.hidden = true; });
  return { selection, advance, onTrail };
}
