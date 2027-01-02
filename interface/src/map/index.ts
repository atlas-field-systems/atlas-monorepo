import * as z from "zod/mini";
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createViewport } from "ridgeline-map";
import { attachEntities } from "ridgeline-map/entities";
import "ridgeline-map/style.css";
import { desk, report, useMotion, usePicture, type Asset, type Sighting } from "../core";
import { useZone } from "../format";
import { point as pointOf, type Point } from "../geo";
import { landingOf, spotOf } from "../sightings";
import { easing, glide, still, takes } from "../moves";
import { useUi, type Outline as Box, type Screen } from "../ui";
import { finish, pointAt } from "../drawings";
import { basemap, nameLayers, roadLayers } from "./basemap";
import { cameraOf, covered } from "./camera";
import { openDrawing } from "./draw";
import { coalesce, heading, layersOf, marker, shifted, type Marker, type Properties } from "./layers";
import { openObservations } from "./observations";
import { cornersOf, openOffline } from "./offline";
import { assetSymbol, colors, draw, everySymbol, headingIcon, stopIcon, targetIcon, type Variant } from "./symbols";
import { sampler } from "./tiles";
import { openSelection } from "./trail";
import tzlookup from "@photostructure/tz-lookup";

export { fixAt } from "./trail";

setWorkerUrl(workerUrl);
const label = { font: ["Archivo"], size: 12.5, color: "#f2f5f5", haloColor: "#0b0d0e", haloWidth: 1.6, anchor: "left", offset: [1.55, 0] } as const;
const quietLabel = { ...label, size: 11.5, color: "#bcc7ca", offset: [1.35, 0] } as const;
const quiet = { enabled: false };

/** Core refuses a page that it lost while the page was opening, so this asks until Core answers. */
async function mapInfo(): ReturnType<typeof desk.mapInfo> {
  for (;;) try { return await desk.mapInfo(); } catch { await new Promise(resolve => setTimeout(resolve, 1000)); }
}

const cameraView = z.object({
  center: z.tuple([z.number(), z.number()]), zoom: z.number(),
  pitch: z.optional(z.number()), bearing: z.optional(z.number()),
  padding: z.optional(z.object({ top: z.number(), bottom: z.number(), left: z.number(), right: z.number() })),
});

export async function openMap(container: HTMLElement) {
  const stage = container.parentElement!;
  const info = await mapInfo();
  const stored = localStorage.getItem("atlas-camera");
  const saved = stored ? cameraView.parse(JSON.parse(stored)) : undefined;
  const { layers } = useUi.getState();
  const viewport = createViewport<Properties>({
    container,
    basemap: basemap(info),
    elevation: { tiles: ["atlas://terrain/{z}/{x}/{y}"], encoding: "terrarium", tileSize: 512, maxzoom: 14 },
    elevationSampler: sampler,
    terrain: layers.terrain,
    hillshade: layers.hillshade,
    hillshadeOptions: { method: "igor", direction: 315, intensity: 0.62, shadowColor: "#040607", highlightColor: "#8fa3a6" },
    entityVisibility: { footprints: layers.cameras, zones: false, groundLines: layers.groundLines },
    camera: saved ?? { center: [-98, 39], zoom: 3 },
    featureDoubleClickZoom: false,
    style: ({ properties }) => ({ icon: properties.icon, circleVisible: false, selected: quiet, hover: quiet }),
    onError: error => console.warn(error.code, error.context, error.cause),
  });
  const { map } = viewport;
  attachEntities(viewport);
  function icon(id: string, make: () => Parameters<typeof viewport.registerIcon>[1]) {
    if (!viewport.getIcon(id)) viewport.registerIcon(id, make());
    return id;
  }
  const symbol = (sidc: string, variant: Variant, size = 21) => icon([sidc, variant, size].join(":"), () => draw(sidc, variant, size));
  const stop = (number: number, confirmed: boolean) => icon(`stop:${number}:${confirmed}`, () => stopIcon(String(number), confirmed));
  // MapLibre can lose a tile's features when a new image arrives while positions update, so every image goes in first.
  for (const { sidc, of } of everySymbol) {
    if (of === "asset") for (const variant of ["plain", "selected", "lost", "ghost"] as const) symbol(sidc, variant);
    else {
      for (const variant of ["plain", "selected", "hollow", "hollow-selected"] as const) symbol(sidc, variant, 17);
      for (const variant of ["plain", "hollow"] as const) symbol(sidc, variant, 10); // One of several behind a Track.
    }
  }
  for (let number = 1; number < 10; number++) for (const confirmed of [true, false]) stop(number, confirmed);
  icon("heading", headingIcon);
  icon("target", targetIcon);
  await viewport.ready;
  if (saved) map.jumpTo(saved);
  const camera = cameraOf(map);

  const styled = (extra: { iconRotationAlignment?: "viewport"; labelStyle?: typeof quietLabel } = {}) => ({ properties }: Marker) => ({
    icon: properties.icon, circleVisible: false, pickRadius: 18, selected: quiet, hover: quiet,
    iconRotation: properties.rotation ?? 0, iconRotationAlignment: "map" as const,
    ...(properties.label && { label: properties.label, labelStyle: label }), ...extra,
  });
  const headings = viewport.addGroup("headings", { interactive: false, style: styled() });
  const courses = viewport.addGroup("courses", { interactive: false, style: styled() });
  const stops = viewport.addGroup("stops", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const sightings = viewport.addGroup("sightings", { style: styled({ iconRotationAlignment: "viewport" }) });
  const tracks = viewport.addGroup("tracks", { style: styled({ iconRotationAlignment: "viewport", labelStyle: quietLabel }) });
  const ghost = viewport.addGroup("ghost", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const assets = viewport.addGroup("assets", { style: styled({ iconRotationAlignment: "viewport" }) });

  function show() {
    const { layers } = useUi.getState();
    viewport.configure({
      terrain: layers.terrain, hillshade: layers.hillshade,
      entityVisibility: { footprints: layers.cameras, zones: false, groundLines: layers.groundLines },
    });
    for (const [ids, on] of [[roadLayers, layers.roads], [nameLayers, layers.names]] as const)
      for (const id of ids) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }
  show();
  useUi.subscribe(ui => ui.layers, show);
  /** The selected symbol is drawn, and clicked, above everything it overlaps. */
  function lift() {
    map.setLayoutProperty("rl:icons", "symbol-sort-key", ["case", ["==", ["get", "_rl_feature_id"], useUi.getState().selected?.id ?? ""], 1, 0]);
  }
  lift();
  useUi.subscribe(ui => ui.selected, lift);

  const overlays = layersOf(map);
  const { flat, fill } = overlays;
  let on: Screen | undefined;
  const visible = () => !!on;
  const repaint = coalesce(paint);
  openOffline(overlays);
  const onShape = openDrawing(viewport, overlays, camera.uncover);
  const observations = openObservations(overlays, { courses, sightings, tracks, symbol }, visible);
  const { selection, advance, onTrail } = openSelection(overlays, { stops, ghost, stop, symbol }, visible, repaint);
  for (const id of ["rl:entity-ground-fill", "rl:entity-ground-line"]) map.moveLayer(id, flat);
  // Ridgeline's own areas and lines are never used here, yet every symbol that moves would draw the ground again for them.
  for (const id of ["rl:fill", "rl:line", "rl:dashed"]) map.setLayoutProperty(id, "visibility", "none");

  // Assets glide between reports instead of jumping once a second.
  let painted = 0;
  let placed = new Map<string, Point>();
  let chasing = false; // The camera still has a way to go to the Asset it follows.
  function feature(asset: Asset, position: Point): Marker {
    const { id, name } = asset;
    const { selected, layers } = useUi.getState();
    const variant = selected?.id === id ? "selected" : asset.contact.status === "no" ? "lost" : "plain";
    const icon = symbol(assetSymbol(asset).sidc, variant);
    const main = marker(id, position, { name, icon, label: name }, report(asset, "position")?.position.altitude);
    const camera = layers.cameras && report(asset, "camera");
    if (camera) main.entity = {
      altitude: main.entity?.altitude ?? { meters: 2, reference: "ground" },
      attachments: [{
        type: "camera", id: "camera", color: colors.friendly, ...camera.orientation,
        fovX: Math.min(170, camera.horizontalFov), fovY: Math.min(170, camera.verticalFov), range: 1500,
        fillOpacity: 0.22, terrainVisibility: true, blockedOpacity: 0, outline: true, outlineWidth: 1, volumeOpacity: 0.05,
      }],
    };
    return main;
  }
  function paint(now: number) {
    if (!on) return;
    if (now - painted < 40) return repaint();
    painted = now;
    const { assets: all } = usePicture.getState();
    // Everything moves together, once something has moved half a pixel. Less than that nobody can see.
    const half = 360 / (512 * 2 ** map.getZoom()) / 2;
    const motion = useMotion.getState();
    const spots = new Map(Object.entries(motion).map(([id, fix]) => [id, fix.at(now)]));
    const stirred = [...spots].some(([id, point]) => shifted(point, placed.get(id), half));
    if (stirred) placed = spots;
    const { selected, follow } = useUi.getState();
    const features: Marker[] = [], ticks: Marker[] = [];
    let gliding = false;
    for (const asset of all) {
      const position = placed.get(asset.id);
      if (!position) continue;
      const { last: to, until } = motion[asset.id]!;
      gliding ||= now < until;
      const main = feature(asset, position);
      features.push(main);
      if (to.heading !== undefined && asset.contact.status !== "no") ticks.push(heading(main, to.heading));
      if (selected?.id === asset.id) advance(asset, position, half);
      if (follow === asset.id && (stirred || chasing) && !camera.moving() && !map.isZooming() && !map.isRotating()) chasing = camera.chase({ ...position, altitude: to.altitude });
    }
    fill(assets, features);
    fill(headings, ticks);
    if (gliding || follow && chasing) repaint();
  }

  function showArea(area: Box) {
    camera.show(cornersOf(area));
  }
  function frameAll(duration?: number, curve?: typeof glide) {
    const spots = Object.values(useMotion.getState()).map(m => m.last);
    if (spots.length) camera.show(spots, true, duration, curve);
  }
  /** Goes to a sighting. One without a spot shows its whole outline. */
  function lookAt(sighting: Sighting) {
    const spot = spotOf(sighting.measurement.location);
    const landing = landingOf(sighting);
    const { outline, height } = sighting.region;
    if (landing) camera.look(landing.middle, 700, Math.max(map.getZoom(), 14));
    else if (spot) camera.look(spot.position, 700, Math.max(map.getZoom(), 14.5));
    else camera.show(outline.coordinates[0].map(corner => ({ ...pointOf(corner), ...(height !== "ground" && { altitude: height.maximum }) })));
  }

  // The maps on the other screens are this same map. The map screen gets its own view back when it opens again.
  let view: typeof saved | ReturnType<typeof currentView> = saved;
  /** Shows the map on this screen. It rests while something covers all of it. */
  function enter(screen: Screen, hidden: boolean) {
    const duration = on && !still() ? takes : 0; // One that was hidden has nothing to glide from.
    camera.stop();
    on = hidden ? undefined : screen;
    if (on) {
      const { selected } = useUi.getState();
      const fix = screen === "asset" && selected && useMotion.getState()[selected.id]?.last;
      if (fix) camera.join(fix, { zoom: 14.6, pitch: 50 }, duration, glide);
      else if (view && screen !== "home") camera.ease({ ...view, center: pointOf(view.center) }, duration, glide);
      else frameAll(duration, glide);
      selection();
      observations();
      const hole = document.querySelector(".hole");
      watch.disconnect();
      if (hole) watch.observe(hole);
      fit();
    }
    if (leaving && !still()) reshape(leaving, windowOf(useUi.getState()));
    leaving = undefined;
  }
  /** The part of the map that shows, by how far it is from each side. On the System screen it is closed against the sidebar. */
  function windowOf(ui: ReturnType<typeof useUi.getState>) {
    const sides = covered(ui);
    return ui.screen === "system" && !ui.boxing ? { left: sides.left, right: container.clientWidth - sides.left } : sides;
  }
  type Window = { left: number; right: number; bottom?: number };
  let leaving: Window | undefined; // As it was on the screen before.
  let reshaping: Animation | undefined;
  /** Between two screens the map lies above the panels while the part that shows goes from one place to the other. */
  function reshape(old: Window, now: Window) {
    const cut = ({ left, right, bottom = old.bottom ?? now.bottom }: Window) => `inset(0px ${right}px ${bottom}px ${left}px)`;
    const start = reshaping?.playState === "running" ? getComputedStyle(stage).clipPath : cut(old);
    reshaping = stage.animate([{ clipPath: start, zIndex: 5 }, { clipPath: cut(now), zIndex: 5 }], { duration: takes, easing });
  }
  /** Keeps the map's own buttons and credits inside the part that shows. Says whether that part changed. */
  let sides = "";
  function fit() {
    const old = sides;
    sides = document.querySelector(".hole") ? Object.entries(covered()).map(([side, pixels]) => `--${side}: ${pixels}px`).join("; ") : "";
    stage.style.cssText = sides;
    return sides !== old;
  }
  const watch = new ResizeObserver(() => { if (fit() && on === "home") frameAll(0); });

  useMotion.subscribe((now, old) => {
    repaint();
    const joined = Object.keys(now).length > Object.keys(old).length;
    if (joined && (on === "home" || on === "map" && !view)) frameAll();
  });
  usePicture.subscribe(p => p.run, () => placed.clear());
  useUi.subscribe((now, old) => { if (now.screen !== old.screen) leaving = windowOf(old); });
  useUi.subscribe(ui => ui.follow, follow => {
    if (!follow) camera.land();
    chasing = !!follow;
    // Zoom around the followed Asset to avoid snapping back to it after a wheel event.
    map.scrollZoom.disable();
    map.scrollZoom.enable(follow ? { around: "center" } : undefined);
    repaint();
  });
  useUi.subscribe(u => !!(u.boxing || u.picking || u.tool), active => {
    map.getCanvas().style.cursor = active ? "crosshair" : "";
  }, { fireImmediately: true });
  function settle() {
    const { lng, lat } = map.getCenter().wrap();
    useZone.setState(tzlookup(lat, lng), true);
  }
  settle();
  map.on("moveend", () => {
    if (camera.moving()) return;
    settle();
    if (on !== "map" && on !== "system") return;
    view = currentView();
    localStorage.setItem("atlas-camera", JSON.stringify(view));
  });
  function currentView() {
    const { lng, lat } = map.getCenter();
    return { center: [lng, lat] as const, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), padding: map.getPadding() };
  }
  // Names fade in and out while the view moves. At rest a fade would redraw the whole map over and over, because some report
  // always just arrived. MapLibre only takes this setting when it starts, and Ridgeline does not pass it on.
  let rest: ReturnType<typeof setTimeout> | undefined;
  map._fadeDuration = 0;
  map.on("move", () => {
    if (!camera.moving() && !map.isMoving()) return;
    map._fadeDuration = 300;
    clearTimeout(rest);
    rest = setTimeout(() => { map._fadeDuration = 0; }, 400);
  });
  map.on("dragstart", () => useUi.setState({ follow: undefined }));

  /** Whether this is the middle of the selected symbol. Its picture is 52 pixels wide, so only there do all four corners hit it. */
  function onSelected({ x, y }: { x: number; y: number }) {
    const { selected } = useUi.getState();
    const corners: [number, number][] = [[x - 14, y - 14], [x + 14, y - 14], [x + 14, y + 14], [x - 14, y + 14]];
    return corners.every(corner => map.queryRenderedFeatures(corner, { layers: ["rl:icons"] }).some(f => f.properties._rl_feature_id === selected?.id)) ? selected : undefined;
  }
  viewport.on("click", ({ features, point, lngLat }) => {
    const { screen, picking, tool, menu, boxing, select } = useUi.getState();
    if (boxing) return;
    const spot = { latitude: lngLat.lat, longitude: lngLat.lng };
    if (menu) return useUi.setState({ menu: undefined });
    if (picking) return useUi.setState({ picking: undefined, draft: { ...spot, assetId: picking } });
    if (tool) { // Ridgeline takes the clicks for everything with more than one corner.
      finish(pointAt(spot));
      return camera.uncover(point);
    }
    const hit = features.at(0);
    const group = hit && viewport.getGroupName(hit.id);
    const target = onSelected(point) ?? (hit && { type: group === "sightings" ? "sighting" : group === "tracks" ? "track" : "asset", id: hit.id });
    if (target) {
      select(target);
      if (screen === "map") camera.uncover(point);
      return;
    }
    const fix = onTrail({ point, lngLat });
    if (fix) return useUi.setState({ at: fix.time });
    const shape = onShape(point);
    if (shape) select(shape);
    else if (screen === "map") select();
    if (shape && screen === "map") camera.uncover(point);
  });
  viewport.on("doubleclick", ({ features }) => {
    const hit = features.at(0);
    const position = hit && useMotion.getState()[hit.id]?.at(performance.now());
    if (position) camera.look(position, 700, Math.max(map.getZoom(), 15));
  });
  viewport.on("contextmenu", ({ lngLat, originalEvent }) => {
    originalEvent.preventDefault();
    useUi.setState({ menu: { x: originalEvent.clientX, y: originalEvent.clientY, latitude: lngLat.lat, longitude: lngLat.lng } });
  });

  /** Asking for another place ends Follow. */
  const leave = <A extends unknown[]>(go: (...where: A) => void) => (...where: A) => { useUi.setState({ follow: undefined }); go(...where); };
  /** Asking for a place opens the map screen first, unless the small map beside an Asset can show it. */
  const onMap = <A extends unknown[]>(go: (...where: A) => void, small = false) => (...where: A) => {
    if (small && useUi.getState().screen === "asset") go(...where);
    else useUi.getState().go("map", undefined, () => camera.redirect(() => go(...where)));
  };
  return {
    map, enter, covered, look: onMap(camera.look, true), lookAt: onMap(lookAt), goTo: onMap(leave(camera.look), true), showAll: onMap(leave(() => frameAll())), showArea: onMap(leave(showArea)),
    ease: camera.ease, zoom: camera.zoom,
  };
}
export type MapView = Awaited<ReturnType<typeof openMap>>;
