import { setWorkerUrl, type DataDrivenPropertyValueSpecification, type ExpressionSpecification, type GeoJSONSource, type SymbolLayerSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createViewport, type MapFeature } from "ridgeline-map";
import { attachEntities } from "ridgeline-map/entities";
import "ridgeline-map/style.css";
import { desk, openTrail, report, useMotion, usePicture, useTrails, type Asset, type Fix, type Sighting } from "../core";
import { clock, speed, useZone } from "../format";
import { between, metres, middleOf, point as pointOf, type Point } from "../geo";
import { aimOf, anchorOf, idOf, spotOf } from "../sightings";
import { tracksOf } from "../tracks";
import { menuOn, useUi } from "../ui";
import { basemap, nameLayers, roadLayers } from "./basemap";
import { assetSymbol, colors, draw, everySymbol, featureColors, headingIcon, sightingSymbol, stopIcon, targetIcon, type Variant } from "./symbols";
import { sampler } from "./tiles";
import tzlookup from "@photostructure/tz-lookup";

setWorkerUrl(workerUrl);
type Properties = { name: string; icon: string; color?: string; rotation?: number; label?: string };
type Line = { type: "Feature"; properties: Record<string, unknown>; geometry: { type: "Point"; coordinates: number[] } | { type: "LineString"; coordinates: [number, number][] } | { type: "Polygon"; coordinates: number[][][] } };
const at = ({ latitude, longitude }: Point): [number, number] => [longitude, latitude];
const lineOf = (points: Point[]): Line => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points.map(at) } });
const label = { font: ["Archivo"], size: 12.5, color: "#f2f5f5", haloColor: "#0b0d0e", haloWidth: 1.6, anchor: "left", offset: [1.55, 0] } as const;
const quiet = { enabled: false };

/** The space the side panels and timeline leave free, in pixels. */
function free() {
  const ui = useUi.getState();
  return { left: 40 + (menuOn(ui) ? 280 : 0), bottom: ui.selected?.type === "asset" ? 116 : 0 };
}

export async function openMap(container: HTMLElement) {
  const info = await desk.mapInfo();
  const saved = localStorage.getItem("atlas-camera");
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
    camera: saved ? JSON.parse(saved) : { center: [-98, 39], zoom: 3 },
    featureDoubleClickZoom: false,
    style: ({ properties }) => ({ icon: properties.icon, circleVisible: false, color: properties.color, selected: quiet, hover: quiet }),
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
    else for (const variant of ["plain", "selected", "hollow", "hollow-selected"] as const) symbol(sidc, variant, 17);
  }
  for (let number = 1; number < 10; number++) for (const confirmed of [true, false]) stop(number, confirmed);
  icon("heading", headingIcon);
  icon("target", targetIcon);
  await viewport.ready;
  if (saved) map.jumpTo(JSON.parse(saved));

  const styled = (extra = {}) => ({ properties }: MapFeature<Properties>) => ({
    icon: properties.icon, circleVisible: false, pickRadius: 18, selected: quiet, hover: quiet,
    color: properties.color, iconRotation: properties.rotation ?? 0, iconRotationAlignment: "map" as const,
    ...(properties.label && { label: properties.label, labelStyle: label }), ...extra,
  });
  const headings = viewport.addGroup<Properties>("headings", { interactive: false, style: styled() });
  const stops = viewport.addGroup<Properties>("stops", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const sightings = viewport.addGroup<Properties>("sightings", { style: styled({ iconRotationAlignment: "viewport" }) });
  const ghost = viewport.addGroup<Properties>("ghost", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const assets = viewport.addGroup<Properties>("assets", { style: styled({ iconRotationAlignment: "viewport" }) });

  // Lines that belong to the Interface sit under every symbol.
  const under = map.getStyle().layers.find(l => l.id.startsWith("rl:") && l.type !== "hillshade")?.id;
  const sources = ["features", "regions", "trail", "tail", "plan", "draft"] as const;
  for (const id of sources)
    map.addSource(id, { type: "geojson", lineMetrics: id === "trail", tolerance: 0.2, data: { type: "FeatureCollection", features: [] } });
  const put = (id: typeof sources[number], ...features: Line[]) =>
    (map.getSource(id) as GeoJSONSource).setData({ type: "FeatureCollection", features } as GeoJSON.FeatureCollection);
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const shape = (type: string): ExpressionSpecification => ["==", ["geometry-type"], type];
  // An area carries its name on one extra point in its middle. On the outline itself the name repeats in every tile.
  const spot: ExpressionSpecification = ["all", shape("Point"), ["!", ["has", "middle"]]];
  const wide = (idle: number): DataDrivenPropertyValueSpecification<number> => ["case", ["get", "selected"], idle * 2, idle];
  map.addLayer({ id: "feature-fill", type: "fill", source: "features", filter: shape("Polygon"), paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.2, 0.09] } }, under);
  map.addLayer({ id: "feature-line", type: "line", source: "features", layout: round, paint: { "line-color": ["get", "color"], "line-width": wide(1.5) } }, under);
  map.addLayer({ id: "feature-reach", type: "line", source: "features", paint: { "line-width": 16, "line-opacity": 0 } }, under);
  map.addLayer({ id: "feature-point", type: "circle", source: "features", filter: spot, paint: { "circle-color": ["get", "color"], "circle-radius": ["case", ["get", "selected"], 7, 5], "circle-stroke-color": ["case", ["get", "selected"], "#ffffff", "#0b0d0e"], "circle-stroke-width": 1.5 } }, under);
  const named: SymbolLayerSpecification["paint"] = { "text-color": ["get", "color"], "text-halo-color": "#0b0d0e", "text-halo-width": 1.4 };
  const name: SymbolLayerSpecification["layout"] = { "text-field": ["get", "label"], "text-font": ["Archivo"], "text-size": 12, "text-allow-overlap": true };
  map.addLayer({ id: "feature-name", type: "symbol", source: "features", filter: ["has", "middle"], layout: name, paint: named }, under);
  map.addLayer({ id: "feature-point-name", type: "symbol", source: "features", filter: spot, layout: { ...name, "text-anchor": "left", "text-offset": [0.9, 0] }, paint: named }, under);
  map.addLayer({ id: "feature-line-name", type: "symbol", source: "features", filter: shape("LineString"), layout: { ...name, "symbol-placement": "line-center", "text-rotation-alignment": "viewport", "text-max-angle": 180, "text-anchor": "right", "text-offset": [-0.8, 0] }, paint: named }, under);
  map.addLayer({ id: "region-fill", type: "fill", source: "regions", paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.2, 0.07] } }, under);
  map.addLayer({ id: "region-line", type: "line", source: "regions", paint: { "line-color": ["get", "color"], "line-opacity": ["case", ["get", "selected"], 1, 0.55], "line-width": ["case", ["get", "selected"], 1.75, 1] } }, under);
  map.addLayer({ id: "region-block", type: "fill-extrusion", source: "regions", filter: ["has", "top"], paint: { "fill-extrusion-color": ["get", "color"], "fill-extrusion-opacity": 0.28, "fill-extrusion-base": ["get", "base"], "fill-extrusion-height": ["get", "top"] } }, under);
  map.addLayer({ id: "trail-case", type: "line", source: "trail", layout: round, paint: { "line-color": "#07090a", "line-width": 5.5, "line-opacity": 0.55 } }, under);
  map.addLayer({
    id: "trail", type: "line", source: "trail", layout: round,
    paint: { "line-width": 2.5, "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, "#2f5866", 0.6, "#4f9ab3", 1, colors.friendly] },
  }, under);
  map.addLayer({ id: "tail", type: "line", source: "tail", layout: round, paint: { "line-width": 2.5, "line-color": colors.friendly } }, under);
  map.addLayer({ id: "trail-reach", type: "line", source: "trail", paint: { "line-width": 22, "line-opacity": 0 } }, under);
  map.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": "#e8ecec", "line-width": 1.5, "line-dasharray": [4, 3] } }, under);
  map.addLayer({ id: "draft", type: "line", source: "draft", paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [1.5, 2] } }, under);

  // Assets glide between reports instead of jumping once a second.
  const shown = new Map<string, { from: Point; to: Fix; began: number; takes: number }>();
  let painting = 0;
  let painted = 0;
  function where(id: string, now: number): Point | undefined {
    const glide = shown.get(id);
    return glide && between(glide.from, glide.to, Math.min(1, (now - glide.began) / glide.takes));
  }
  function moved(motion = useMotion.getState()) {
    const now = performance.now();
    for (const [id, { last, previous }] of Object.entries(motion)) {
      const glide = shown.get(id);
      if (glide?.to === last) continue;
      const near = previous && last.time - previous.time < 3000 && metres(previous, last) < 300;
      shown.set(id, { from: near && where(id, now) || last, to: last, began: now, takes: near ? last.time - previous.time : 1 });
    }
    painting ||= requestAnimationFrame(paint);
  }
  function feature(asset: Asset, position: Point): MapFeature<Properties> {
    const { sidc } = assetSymbol(asset);
    const { selected, layers } = useUi.getState();
    const variant = selected?.id === asset.id ? "selected" : asset.contact.status === "no" ? "lost" : "plain";
    const altitude = report(asset, "position")?.position.altitude;
    const camera = report(asset, "camera");
    return {
      type: "Feature", id: asset.id, geometry: { type: "Point", coordinates: at(position) },
      properties: { name: asset.name, icon: symbol(sidc, variant), label: asset.name },
      ...((altitude !== undefined || layers.cameras && camera) && { entity: {
        altitude: altitude === undefined ? { meters: 2, reference: "ground" as const } : { meters: altitude, reference: "sea-level" as const },
        ...(layers.cameras && camera && { attachments: [{
          type: "camera" as const, id: "camera", color: colors.friendly, bearing: camera.orientation.bearing, elevation: camera.orientation.elevation,
          fovX: Math.min(170, camera.horizontalFov), fovY: Math.min(170, camera.verticalFov), range: 1500,
          fillOpacity: 0.22, terrainVisibility: true, blockedOpacity: 0, outline: true, outlineWidth: 1, volumeOpacity: 0.05,
        }] }),
      } }),
    };
  }
  function paint(now: number) {
    painting = 0;
    if (now - painted < 40) return void (painting = requestAnimationFrame(paint));
    painted = now;
    const { assets: all } = usePicture.getState();
    const { selected, follow } = useUi.getState();
    const features: MapFeature<Properties>[] = [], ticks: MapFeature<Properties>[] = [];
    let gliding = false;
    for (const asset of all) {
      const position = where(asset.id, now);
      if (!position) continue;
      const { began, takes, to } = shown.get(asset.id)!;
      gliding ||= now - began < takes;
      const main = feature(asset, position);
      features.push(main);
      if (to.heading !== undefined && asset.contact.status !== "no") ticks.push({
        ...main, id: asset.id + "/heading", ...(main.entity && { entity: { altitude: main.entity.altitude } }),
        properties: { name: asset.name, icon: "heading", rotation: to.heading },
      });
      if (selected?.id === asset.id) {
        const trail = useTrails.getState()[asset.id];
        if (trail?.length) put("tail", lineOf([trail.at(-2) ?? position, position]));
        route(asset, position);
      }
      if (follow === asset.id && !map.isZooming() && !map.isRotating()) gliding = chase(position) || gliding;
    }
    assets.set(features);
    headings.set(ticks);
    if (gliding) painting = requestAnimationFrame(paint);
  }

  const destination = (asset: Asset, id: string): Point | undefined => {
    const action = desk.task(id)?.action;
    if (action?.command === "move-to") return action.position;
    if (action?.command === "return-home") return useTrails.getState()[asset.id]?.[0];
  };
  function route(asset: Asset, from: Point) {
    const targets = asset.wantedQueue.map(id => destination(asset, id)).filter(p => p !== undefined);
    put("plan", ...(targets.length ? [lineOf([from, ...targets])] : []));
    const { draft } = useUi.getState();
    put("draft", ...(draft ? [lineOf([targets.at(-1) ?? from, draft])] : []));
  }

  /** Core's outline of where the thing could be, as a block of air when it has a height range. */
  function regionOf(sighting: Sighting, selected: boolean): Line[] {
    const { outline, height } = sighting.region;
    const properties = { color: colors[sightingSymbol(sighting).affiliation], selected };
    const aim = aimOf(sighting);
    const ground = height === "ground" ? undefined : map.queryTerrainElevation(at(anchorOf(sighting))) ?? 0;
    return [
      {
        type: "Feature", geometry: outline as Extract<Line["geometry"], { type: "Polygon" }>,
        properties: { ...properties, ...(height !== "ground" && { base: height.minimum - ground!, top: height.maximum - ground! }) },
      },
      ...(aim ? [{ ...lineOf(aim), properties }] : []),
    ];
  }

  function selection() {
    const { selected, at: instant, draft, picking } = useUi.getState();
    const { assets: all, sightings: seen } = usePicture.getState();
    const asset = selected?.type === "asset" ? all.find(a => a.id === selected.id) : undefined;
    const trail = asset && useTrails.getState()[asset.id];
    if (asset) openTrail(asset.id);
    put("trail", ...(trail && trail.length > 2 ? [lineOf(trail.slice(0, -1))] : []));
    if (!asset) for (const id of ["tail", "plan", "draft"] as const) put(id);

    const marks: MapFeature<Properties>[] = [];
    asset?.wantedQueue.forEach((id, i) => {
      const point = destination(asset, id);
      const confirmed = asset.queue?.taskIds.includes(id) ?? false;
      if (point) marks.push({
        type: "Feature", id: "stop/" + id, geometry: { type: "Point", coordinates: at(point) },
        properties: { name: id, icon: stop(i + 1, confirmed) },
      });
    });
    if (draft) marks.push({ type: "Feature", id: "draft", geometry: { type: "Point", coordinates: at(draft) }, properties: { name: "Draft", icon: "target" } });
    stops.set(marks);

    const then = instant !== undefined && trail && fixAt(trail, instant);
    ghost.set(asset && then ? [{
      type: "Feature", id: "ghost", geometry: { type: "Point", coordinates: at(then) },
      properties: { name: "Then", icon: symbol(assetSymbol(asset).sidc, "ghost"), label: clock(instant) },
      ...(then.altitude !== undefined && { entity: { altitude: { meters: then.altitude, reference: "sea-level" } } }),
    }] : []);
    map.getCanvas().style.cursor = picking ? "crosshair" : "";

    const visible = useUi.getState().layers.sightings ? seen : [];
    const marked = selected?.type === "track" ? tracksOf(seen).find(t => t.id === selected.id)?.from.map(idOf) ?? [] : [selected?.id];
    sightings.set(visible.map(sighting => {
      const { location } = sighting.measurement;
      const id = idOf(sighting);
      const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
      const variant = (spotOf(location) ? marked.includes(id) ? "selected" : "plain" : marked.includes(id) ? "hollow-selected" : "hollow");
      return {
        type: "Feature", id, geometry: { type: "Point", coordinates: at(anchorOf(sighting)) },
        properties: { name: id, icon: symbol(sightingSymbol(sighting).sidc, variant, 17) },
        ...(altitude !== undefined && { entity: { altitude: { meters: altitude, reference: "sea-level" } } }),
      };
    }));
    put("features", ...(useUi.getState().layers.features ? usePicture.getState().features : []).flatMap((f): Line[] => {
      const properties = { id: f.id, label: f.label, color: featureColors[f.colour], selected: selected?.type === "feature" && selected.id === f.id };
      const outline: Line = { type: "Feature", properties, geometry: f.geometry as Line["geometry"] };
      if (f.geometry.type !== "Polygon") return [outline];
      return [outline, { type: "Feature", properties: { ...properties, middle: true }, geometry: { type: "Point", coordinates: at(middleOf(f.geometry)) } }];
    }));
    put("regions", ...visible.flatMap(sighting => regionOf(sighting, marked.includes(idOf(sighting)))));
    painting ||= requestAnimationFrame(paint);
  }

  // The map's middle is the middle of what the sidebar and timeline leave free, so zooming and tilting turn around what you see.
  function look(position: Point & { altitude?: number }, duration = 600, zoom = map.getZoom()) {
    // On a tilted map something high up is drawn far above its spot, so stay far enough out to see it.
    const { altitude, latitude } = position;
    const height = altitude === undefined ? 0 : altitude - (map.queryTerrainElevation(at(position)) ?? altitude);
    const rise = height * Math.sin((map.getPitch() * Math.PI) / 180);
    const closest = rise > 0 ? Math.log2((Math.cos((latitude * Math.PI) / 180) * 40_075_016 * container.clientHeight * 0.18) / (512 * rise)) : Infinity;
    map.easeTo({ center: at(position), zoom: Math.min(zoom, closest), padding: free(), duration, essential: true });
  }
  /** Moves part of the way to a followed Asset. Says whether there is still a way to go. */
  function chase(position: Point) {
    const center = map.getCenter(), padding = map.getPadding(), wanted = free();
    const { x, y } = map.project(at(position)), middle = map.project(center);
    const step = (from: number, to: number) => from + (to - from) * 0.3;
    map.jumpTo({
      center: [step(center.lng, position.longitude), step(center.lat, position.latitude)],
      padding: { left: step(padding.left ?? 0, wanted.left), bottom: step(padding.bottom ?? 0, wanted.bottom) },
    });
    return Math.hypot(x - middle.x, y - middle.y) > 1;
  }
  /** Slides the map just enough that the sidebar and timeline do not open over what was clicked. */
  function uncover({ x, y }: { x: number; y: number }) {
    const { left, bottom } = free();
    const right = Math.max(0, left + 60 - x), up = Math.max(0, y - (container.clientHeight - bottom - 60));
    if (right || up) map.panBy([-right, up], { duration: 280, essential: true });
  }
  function zoom(by: number) {
    const { left, bottom } = free(), { clientWidth, clientHeight } = container;
    const around = useUi.getState().follow ? undefined : map.unproject([(left + clientWidth) / 2, (clientHeight - bottom) / 2]);
    map.easeTo({ zoom: Math.round(map.getZoom()) + by, around, duration: 300 });
  }
  function frame(points: Point[], level = false, duration = 700) {
    const lng = points.map(p => p.longitude), lat = points.map(p => p.latitude);
    const { left, bottom } = free();
    const { clientWidth, clientHeight } = container;
    map.jumpTo({ center: map.unproject([clientWidth / 2, clientHeight / 2]), padding: { top: 0, right: 0, left: 0, bottom: 0 } });
    const camera = map.cameraForBounds([[Math.min(...lng), Math.min(...lat)], [Math.max(...lng), Math.max(...lat)]],
      { padding: { left: left + 90, right: 110, top: 130, bottom: bottom + 110 }, maxZoom: 15, bearing: level ? 0 : map.getBearing() });
    if (camera) map.easeTo({ ...camera, ...(level && { pitch: 0 }), duration, essential: true });
  }
  function frameAll(duration?: number) {
    const points = Object.values(useMotion.getState()).map(m => m.last);
    if (points.length) frame(points, true, duration);
  }
  /** Goes to a sighting. One without a spot shows its whole outline. */
  function lookAt(sighting: Sighting) {
    const spot = spotOf(sighting.measurement.location);
    if (spot) look(spot.position, 700, Math.max(map.getZoom(), 14.5));
    else frame(sighting.region.outline.coordinates[0].map(pointOf));
  }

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
  moved();
  selection();
  if (!saved) frameAll(0);

  useMotion.subscribe(moved);
  useTrails.subscribe(selection);
  usePicture.subscribe((now, old) => {
    if (now.run !== old.run) shown.clear();
    if (now.assets !== old.assets || now.tasks !== old.tasks || now.sightings !== old.sightings || now.features !== old.features) selection();
  });
  useUi.subscribe((now, old) => {
    if (now.layers !== old.layers) show();
    if (now.follow !== old.follow) {
      // While following, the wheel zooms on the Asset. Zooming on the pointer would drag the map off it and snap back.
      map.scrollZoom.disable();
      map.scrollZoom.enable(now.follow ? { around: "center" } : undefined);
      moved();
    }
    if (now.selected !== old.selected || now.at !== old.at || now.draft !== old.draft || now.picking !== old.picking || now.layers !== old.layers) selection();
  });
  function settle() {
    const { lng, lat } = map.getCenter().wrap();
    useZone.setState(tzlookup(lat, lng), true);
  }
  settle();
  map.on("moveend", () => {
    settle();
    const { lng, lat } = map.getCenter();
    localStorage.setItem("atlas-camera", JSON.stringify({ center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), padding: map.getPadding() }));
  });
  map.on("dragstart", () => useUi.setState({ follow: undefined }));

  // The trail answers the pointer. Hover reads it, a click pins that moment.
  const tip = document.createElement("div");
  tip.className = "trail-tip";
  container.append(tip);
  function onTrail(event: { point: { x: number; y: number }; lngLat: { lng: number; lat: number } }) {
    const { selected, picking } = useUi.getState();
    const trail = selected?.type === "asset" && !picking && useTrails.getState()[selected.id];
    if (!trail || !map.queryRenderedFeatures([event.point.x, event.point.y], { layers: ["trail-reach"] }).length) return;
    return nearest(trail, { latitude: event.lngLat.lat, longitude: event.lngLat.lng });
  }
  map.on("mousemove", event => {
    const fix = onTrail(event);
    tip.hidden = !fix;
    if (!fix) return;
    const { x, y } = map.project(at(fix));
    tip.style.transform = `translate(${x}px, ${y}px)`;
    tip.dataset.text = clock(fix.time) + "   " + speed(fix.speed);
  });
  map.on("mouseout", () => { tip.hidden = true; });

  viewport.on("click", ({ features, point, lngLat }) => {
    const { picking, menu, select } = useUi.getState();
    const spot = { latitude: lngLat.lat, longitude: lngLat.lng };
    if (menu) return useUi.setState({ menu: undefined });
    if (picking) return useUi.setState({ picking: undefined, draft: { ...spot, assetId: picking } });
    const [hit] = features;
    if (hit) {
      select({ type: viewport.getGroupName(hit.id) === "sightings" ? "sighting" : "asset", id: hit.id });
      return uncover(point);
    }
    const fix = onTrail({ point, lngLat });
    if (fix) return useUi.setState({ at: fix.time });
    const [shape] = map.queryRenderedFeatures([point.x, point.y], { layers: ["feature-point", "feature-name", "feature-point-name", "feature-line-name", "feature-reach"] });
    select(shape && { type: "feature", id: shape.properties.id });
    if (shape) uncover(point);
  });
  viewport.on("doubleclick", ({ features: [hit] }) => {
    const position = hit && where(hit.id, performance.now());
    if (position) look(position, 700, Math.max(map.getZoom(), 15));
  });
  viewport.on("contextmenu", ({ lngLat, originalEvent }) => {
    originalEvent.preventDefault();
    useUi.setState({ menu: { x: originalEvent.clientX, y: originalEvent.clientY, latitude: lngLat.lat, longitude: lngLat.lng } });
  });

  return { map, look, lookAt, zoom, frameAll };
}
export type MapView = Awaited<ReturnType<typeof openMap>>;

export function fixAt(trail: Fix[], time: number) {
  let low = 0, high = trail.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (trail[middle].time <= time) low = middle;
    else high = middle - 1;
  }
  return trail[low];
}
/** The closest fix, taking the latest pass where a road was driven more than once. */
function nearest(trail: Fix[], point: Point) {
  const closest = Math.min(...trail.map(f => metres(f, point)));
  return trail.findLast(f => metres(f, point) <= closest + 6)!;
}
