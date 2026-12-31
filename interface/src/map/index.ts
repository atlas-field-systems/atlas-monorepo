import { setWorkerUrl, type DataDrivenPropertyValueSpecification, type ExpressionSpecification, type GeoJSONSource, type LineLayerSpecification, type SymbolLayerSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createViewport, type MapFeature } from "ridgeline-map";
import { attachEntities } from "ridgeline-map/entities";
import "ridgeline-map/style.css";
import { desk, openTrail, report, useMotion, usePicture, useTrails, type Asset, type Fix, type Sighting } from "../core";
import { openReports, useReports, useSeen } from "../seen";
import { clock, distance, speed, useZone } from "../format";
import { between, metres, middleOf, point as pointOf, type Point } from "../geo";
import { aimOf, anchorOf, idOf, landingOf, spotOf, timeOf } from "../sightings";
import { legsOf } from "../legs";
import { tracksOf } from "../tracks";
import { easing, glide, still, takes } from "../moves";
import { useUi, type Screen } from "../ui";
import { finish, pointAt, useDrawings, useMeasured, useSketch, type Drawing } from "../drawings";
import { confirmedQueue, orderOf } from "../work";
import { basemap, nameLayers, roadLayers } from "./basemap";
import { assetSymbol, colors, draw, everySymbol, featureColors, headingIcon, sightingSymbol, stopIcon, targetIcon, type Variant } from "./symbols";
import { cameraOf, covered } from "./camera";
import { beamPieces } from "./beam";
import { openDrawing } from "./draw";
import { blockOf, solidLayer, type Piece } from "./solids";
import { sampler, useHeights } from "./tiles";
import tzlookup from "@photostructure/tz-lookup";

setWorkerUrl(workerUrl);
type Properties = { name: string; icon: string; color?: string; rotation?: number; label?: string };
type Line = { type: "Feature"; properties: Record<string, unknown>; geometry: { type: "Point"; coordinates: number[] } | { type: "LineString" | "MultiPoint"; coordinates: [number, number][] } | { type: "Polygon"; coordinates: number[][][] } };
const at = ({ latitude, longitude }: Point): [number, number] => [longitude, latitude];
const lineOf = (points: Point[]): Line => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points.map(at) } });
/** A trail in up to sixty pieces that get brighter towards now. One line of ten hours of driving is over the length MapLibre says it can draw. */
function trailOf(trail: Fix[]) {
  const each = Math.max(1, Math.ceil((trail.length - 1) / 60)), pieces: Line[] = [];
  for (let start = 0; start < trail.length - 1; start += each) pieces.push({ ...lineOf(trail.slice(start, start + each + 1)), properties: { part: Math.min(1, (start + each) / (trail.length - 1)) } });
  return pieces;
}
const label = { font: ["Archivo"], size: 12.5, color: "#f2f5f5", haloColor: "#0b0d0e", haloWidth: 1.6, anchor: "left", offset: [1.55, 0] } as const;
const quietLabel = { ...label, size: 11.5, color: "#bcc7ca", offset: [1.35, 0] } as const;
const quiet = { enabled: false };
type Box = NonNullable<ReturnType<typeof useUi.getState>["box"]>;
const cornersOf = ({ west, east, south, north }: Box): Point[] =>
  [[south, west], [south, east], [north, east], [north, west], [south, west]].map(([latitude, longitude]) => ({ latitude, longitude }));

/** Core refuses a page that it lost while the page was opening, so this asks until Core answers. */
async function mapInfo(): ReturnType<typeof desk.mapInfo> {
  for (;;) try { return await desk.mapInfo(); } catch { await new Promise(resolve => setTimeout(resolve, 1000)); }
}

export async function openMap(container: HTMLElement) {
  const info = await mapInfo();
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
    else {
      for (const variant of ["plain", "selected", "hollow", "hollow-selected"] as const) symbol(sidc, variant, 17);
      for (const variant of ["plain", "hollow"] as const) symbol(sidc, variant, 10); // One of several behind a Track.
    }
  }
  for (let number = 1; number < 10; number++) for (const confirmed of [true, false]) stop(number, confirmed);
  icon("heading", headingIcon);
  icon("target", targetIcon);
  await viewport.ready;
  if (saved) map.jumpTo(JSON.parse(saved));
  const camera = cameraOf(map);

  const styled = (extra = {}) => ({ properties }: MapFeature<Properties>) => ({
    icon: properties.icon, circleVisible: false, pickRadius: 18, selected: quiet, hover: quiet,
    color: properties.color, iconRotation: properties.rotation ?? 0, iconRotationAlignment: "map" as const,
    ...(properties.label && { label: properties.label, labelStyle: label }), ...extra,
  });
  const headings = viewport.addGroup<Properties>("headings", { interactive: false, style: styled() });
  const courses = viewport.addGroup<Properties>("courses", { interactive: false, style: styled() });
  const stops = viewport.addGroup<Properties>("stops", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const sightings = viewport.addGroup<Properties>("sightings", { style: styled({ iconRotationAlignment: "viewport" }) });
  const tracks = viewport.addGroup<Properties>("tracks", { style: styled({ iconRotationAlignment: "viewport", labelStyle: quietLabel }) });
  const ghost = viewport.addGroup<Properties>("ghost", { interactive: false, style: styled({ iconRotationAlignment: "viewport" }) });
  const assets = viewport.addGroup<Properties>("assets", { style: styled({ iconRotationAlignment: "viewport" }) });

  // Lines that belong to the Interface sit under every symbol. MapLibre lays areas and lines over the terrain in one go as long
  // as nothing else comes between them. Every extra go is drawn again for all of the ground whenever an Asset moves.
  const { layers: stock } = map.getStyle();
  const under = stock.find(l => l.id.startsWith("rl:") && l.type !== "hillshade")?.id, flat = stock.find(l => l.type === "symbol")?.id;
  const sources = ["offline", "features", "regions", "reports", "trail", "tail", "plan", "draft"] as const;
  for (const id of sources)
    map.addSource(id, { type: "geojson", tolerance: 0.2, data: { type: "FeatureCollection", features: [] } });
  // Handing the map something it already shows makes it rebuild every symbol, so only changes go through.
  const drawn = new Map<unknown, string>();
  function changed(what: unknown, features: unknown[]) {
    const text = JSON.stringify(features);
    return drawn.get(what) !== text && !!drawn.set(what, text);
  }
  const put = (id: typeof sources[number], ...features: Line[]) => {
    if (changed(id, features)) (map.getSource(id) as GeoJSONSource).setData({ type: "FeatureCollection", features } as GeoJSON.FeatureCollection);
  };
  const fill = (group: typeof assets, features: MapFeature<Properties>[]) => { if (changed(group, features)) group.set(features); };
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const shape = (type: string): ExpressionSpecification => ["==", ["geometry-type"], type];
  // An area carries its name on one extra point in its middle. On the outline itself the name repeats in every tile.
  const spot: ExpressionSpecification = ["all", shape("Point"), ["!", ["has", "middle"]]];
  const wide = (idle: number): DataDrivenPropertyValueSpecification<number> => ["case", ["get", "selected"], idle * 2, idle];
  map.addLayer({ id: "offline-fill", type: "fill", source: "offline", paint: { "fill-color": "#e8ecec", "fill-opacity": 0.06 } }, flat);
  map.addLayer({ id: "offline", type: "line", source: "offline", paint: { "line-color": "#e8ecec", "line-width": 1.5, "line-dasharray": [4, 3] } }, flat);
  map.addLayer({ id: "feature-fill", type: "fill", source: "features", filter: shape("Polygon"), paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.17, 0.07] } }, flat);
  const outline = { "line-color": ["get", "color"], "line-width": wide(1.5), "line-opacity": ["case", ["get", "selected"], 1, 0.8] } as const satisfies LineLayerSpecification["paint"];
  map.addLayer({ id: "feature-line", type: "line", source: "features", filter: ["!", ["has", "private"]], layout: round, paint: outline }, flat);
  map.addLayer({ id: "private-line", type: "line", source: "features", filter: ["has", "private"], paint: { ...outline, "line-width": ["case", ["get", "selected"], 2.5, 1.75], "line-dasharray": [3, 2] } }, flat);
  map.addLayer({ id: "feature-reach", type: "line", source: "features", filter: ["has", "id"], paint: { "line-width": 16, "line-opacity": 0 } }, flat);
  map.addLayer({ id: "feature-point", type: "circle", source: "features", filter: spot, paint: { "circle-color": ["get", "color"], "circle-radius": ["case", ["get", "selected"], 7, 5], "circle-stroke-color": ["case", ["get", "selected"], "#ffffff", "#0b0d0e"], "circle-stroke-width": 1.5 } }, under);
  const named: SymbolLayerSpecification["paint"] = { "text-color": ["get", "color"], "text-halo-color": "#0b0d0e", "text-halo-width": 1.4 };
  const name: SymbolLayerSpecification["layout"] = { "text-field": ["get", "label"], "text-font": ["Archivo"], "text-size": 12, "text-allow-overlap": true };
  map.addLayer({ id: "feature-name", type: "symbol", source: "features", filter: ["has", "middle"], layout: { ...name, "text-offset": ["case", ["get", "held"], ["literal", [0, 1.7]], ["literal", [0, 0]]] }, paint: named }, under);
  map.addLayer({ id: "feature-point-name", type: "symbol", source: "features", filter: spot, layout: { ...name, "text-anchor": "left", "text-offset": [0.9, 0] }, paint: named }, under);
  map.addLayer({ id: "feature-line-name", type: "symbol", source: "features", filter: shape("LineString"), layout: { ...name, "symbol-placement": "line-center", "text-rotation-alignment": "viewport", "text-max-angle": 180, "text-anchor": "right", "text-offset": [-0.8, 0] }, paint: named }, under);
  map.addLayer({ id: "region-fill", type: "fill", source: "regions", paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.2, 0.07] } }, flat);
  map.addLayer({ id: "region-line", type: "line", source: "regions", paint: { "line-color": ["get", "color"], "line-opacity": ["case", ["get", "selected"], 1, 0.55], "line-width": ["case", ["get", "selected"], 1.75, 1] } }, flat);
  map.addLayer({ id: "report", type: "circle", source: "reports", paint: { "circle-color": ["get", "color"], "circle-opacity": 0.85, "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 1.25, 16, 2.5] } }, under);
  map.addLayer({ id: "trail-case", type: "line", source: "trail", layout: round, paint: { "line-color": "#07090a", "line-width": 5.5, "line-opacity": 0.55 } }, flat);
  map.addLayer({
    id: "trail", type: "line", source: "trail", layout: round,
    paint: { "line-width": 2.5, "line-color": ["interpolate", ["linear"], ["get", "part"], 0, "#2f5866", 0.6, "#4f9ab3", 1, colors.friendly] },
  }, flat);
  map.addLayer({ id: "tail", type: "line", source: "tail", layout: round, paint: { "line-width": 2.5, "line-color": colors.friendly } }, flat);
  map.addLayer({ id: "trail-reach", type: "line", source: "trail", paint: { "line-width": 22, "line-opacity": 0 } }, flat);
  map.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": "#e8ecec", "line-width": 1.5, "line-dasharray": [4, 3] } }, flat);
  map.addLayer({ id: "draft", type: "line", source: "draft", paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [1.5, 2] } }, flat);
  for (const id of ["rl:entity-ground-fill", "rl:entity-ground-line"]) map.moveLayer(id, flat);
  // Ridgeline's own areas and lines are never used here, yet every symbol that moves would draw the ground again for them.
  for (const id of ["rl:fill", "rl:line", "rl:dashed"]) map.setLayoutProperty(id, "visibility", "none");
  const solids = solidLayer(map);
  map.addLayer(solids.layer, under);

  // Assets glide between reports instead of jumping once a second.
  let on: Screen | undefined;
  const shown = new Map<string, { from: Point; to: Fix; began: number; takes: number }>();
  let painting = 0;
  let painted = 0;
  let placed = new Map<string, Point>();
  // Where the lines meet the selected Asset. Changing a line draws all of the ground again, so they follow in steps of
  // eight pixels, which stay hidden under the symbol.
  let reached: Point & { id: string } | undefined;
  let chasing = false; // The camera still has a way to go to the Asset it follows.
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
    if (!on) return;
    if (now - painted < 40) return void (painting = requestAnimationFrame(paint));
    painted = now;
    const { assets: all } = usePicture.getState();
    // Everything moves together, once something has moved half a pixel. Less than that nobody can see.
    const half = 360 / (512 * 2 ** map.getZoom()) / 2;
    const spots = new Map(all.flatMap(({ id }) => { const spot = where(id, now); return spot ? [[id, spot] as const] : []; }));
    const stirred = [...spots].some(([id, { latitude, longitude }]) => {
      const old = placed.get(id);
      return !old || Math.abs(old.longitude - longitude) > half || Math.abs(old.latitude - latitude) > half;
    });
    if (stirred) placed = spots;
    const { selected, follow } = useUi.getState();
    const features: MapFeature<Properties>[] = [], ticks: MapFeature<Properties>[] = [];
    let gliding = false;
    for (const asset of all) {
      const position = placed.get(asset.id);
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
        const { longitude, latitude } = position, step = 16 * half;
        if (reached?.id !== asset.id || Math.abs(reached.longitude - longitude) > step || Math.abs(reached.latitude - latitude) > step) reached = { ...position, id: asset.id };
        if (trail?.length) put("tail", lineOf([trail.at(-2) ?? position, reached]));
        route(asset, to, reached);
      }
      if (follow === asset.id && (stirred || chasing) && !camera.moving() && !map.isZooming() && !map.isRotating()) chasing = camera.chase({ ...position, altitude: to.altitude });
    }
    fill(assets, features);
    fill(headings, ticks);
    if (gliding || follow && chasing) painting = requestAnimationFrame(paint);
  }

  function route(asset: Asset, fix: Fix, marker: Point) {
    const tasks = orderOf(asset).flatMap(id => desk.task(id) ?? []);
    const { start, legs, end } = legsOf(asset, tasks, fix, marker);
    const paths: Point[][] = start ? [[start]] : [];
    for (const { from, to } of legs) {
      if (!to) continue;
      if (from) paths.at(-1)!.push(to);
      else paths.push([to]);
    }
    put("plan", ...paths.filter(path => path.length > 1).map(lineOf));
    const { draft } = useUi.getState();
    put("draft", ...(draft && end ? [lineOf([end, draft])] : []));
  }

  /** Where the thing could be, on the ground and in the air. Core gives the outline and heights. */
  function regionOf(sighting: Sighting, selected: boolean): { ground: Line[]; air: Piece[] } {
    const { outline, height } = sighting.region;
    const color = colors[sightingSymbol(sighting).affiliation];
    const area = (coordinates: unknown): Line => ({ type: "Feature", properties: { color, selected }, geometry: { type: "Polygon", coordinates: coordinates as number[][][] } });
    const aim = aimOf(sighting);
    const ground = [area(outline.coordinates), ...(aim ? [{ ...lineOf(aim), properties: { color, selected } }] : [])];
    if (height === "ground") return { ground, air: beamPieces(sighting, color, selected) };
    // An area seen from above stands on the ground. A spot with an altitude hangs in the air.
    const lowest = () => Math.min(...outline.coordinates[0].map(([lng, lat]) => map.queryTerrainElevation([lng, lat]) ?? height.minimum));
    const down = sighting.measurement.location.form === "area" ? lowest() - 50 : undefined;
    return { ground, air: blockOf(outline.coordinates, height.minimum, height.maximum, color, selected, down) };
  }

  /** Every report behind the selected Track or Observation, as a dot where it was seen. */
  function reports() {
    const { selected, seen: { from = -Infinity, to = Infinity } } = useUi.getState();
    const seen = useSeen.getState();
    const behind = selected?.type === "track" ? tracksOf(seen).find(t => t.id === selected.id)?.from ?? []
      : selected?.type === "sighting" ? seen.filter(s => idOf(s) === selected.id) : [];
    behind.forEach(openReports);
    put("reports", ...behind.flatMap((sighting): Line[] => {
      const all = (useReports.getState()[idOf(sighting)] ?? []).filter(report => timeOf(report) >= from && timeOf(report) <= to);
      const spots = all.flatMap(report => spotOf(report.measurement.location)?.position ?? []);
      return [{ type: "Feature", properties: { color: colors[sightingSymbol(sighting).affiliation] }, geometry: { type: "MultiPoint", coordinates: spots.map(at) } }];
    }));
  }

  let laid: Fix[] | undefined;
  function selection() {
    if (!on) return;
    const { selected, at: instant, draft, picking, tool } = useUi.getState();
    const { assets: all } = usePicture.getState();
    const asset = selected?.type === "asset" ? all.find(a => a.id === selected.id) : undefined;
    const trail = asset && useTrails.getState()[asset.id];
    if (asset) openTrail(asset.id);
    if (trail !== laid) (map.getSource("trail") as GeoJSONSource).setData({ type: "FeatureCollection", features: trail ? trailOf(trail.slice(0, -1)) as GeoJSON.Feature[] : [] });
    laid = trail;
    if (!asset) for (const id of ["tail", "plan", "draft"] as const) put(id);

    const marks: MapFeature<Properties>[] = [];
    const confirmed = asset && confirmedQueue(asset);
    if (asset) orderOf(asset).forEach((id, i) => {
      const action = desk.task(id)?.action;
      if (action?.command === "move-to") marks.push({
        type: "Feature", id: "stop/" + id, geometry: { type: "Point", coordinates: at(action.position) },
        properties: { name: id, icon: stop(i + 1, confirmed?.[i] === id) },
      });
    });
    if (draft) marks.push({ type: "Feature", id: "draft", geometry: { type: "Point", coordinates: at(draft) }, properties: { name: "Draft", icon: "target" } });
    fill(stops, marks);

    const then = instant !== undefined && trail && fixAt(trail, instant);
    fill(ghost, asset && then ? [{
      type: "Feature", id: "ghost", geometry: { type: "Point", coordinates: at(then) },
      properties: { name: "Then", icon: symbol(assetSymbol(asset).sidc, "ghost"), label: clock(instant) },
      ...(then.altitude !== undefined && { entity: { altitude: { meters: then.altitude, reference: "sea-level" } } }),
    }] : []);
    map.getCanvas().style.cursor = picking || tool ? "crosshair" : "";

    // One symbol per thing. A Track stands in for the Observations it was built from until one of them is asked for.
    const { layers } = useUi.getState();
    const seen = useSeen.getState();
    const built = layers.tracks ? tracksOf(seen) : [];
    const marked = (sighting: Sighting) => selected?.type === "sighting" && selected.id === idOf(sighting);
    const shown = seen.map(sighting => ({ sighting, track: built.find(t => t.from.includes(sighting)) })).filter(({ sighting, track }) =>
      marked(sighting) || track && track.id === selected?.id || sighting.measurement.sourceId === selected?.id || layers.sightings && !track);
    const standing = built.filter(({ from }) => !from.some(marked)).map(({ id, name, position, heading, from }): [MapFeature<Properties>, number?] => [{
      type: "Feature", id, geometry: { type: "Point", coordinates: at(position) },
      properties: { name, icon: symbol(sightingSymbol(from[0]).sidc, selected?.id === id ? "selected" : "plain", 17), label: name },
      ...(position.altitude !== undefined && { entity: { altitude: { meters: position.altitude, reference: "sea-level" } } }),
    }, heading]);
    fill(tracks, standing.map(([track]) => track));
    fill(courses, standing.flatMap(([track, heading]) => heading === undefined ? [] : [{ ...track, id: track.id + "/heading", properties: { name: track.properties.name, icon: "heading", rotation: heading } }]));
    fill(sightings, shown.filter(({ sighting, track }) => !track || track.from.length > 1 || marked(sighting)).map(({ sighting, track }) => {
      const { location } = sighting.measurement;
      const id = idOf(sighting);
      const altitude = location.form === "point" ? location.position.altitude : location.form === "area" ? location.altitude : undefined;
      const variant = (spotOf(location) ? marked(sighting) ? "selected" : "plain" : marked(sighting) ? "hollow-selected" : "hollow");
      return {
        type: "Feature", id, geometry: { type: "Point", coordinates: at(anchorOf(sighting)) },
        properties: { name: id, icon: symbol(sightingSymbol(sighting).sidc, variant, track && !marked(sighting) ? 10 : 17) },
        ...(altitude !== undefined && { entity: { altitude: { meters: altitude, reference: "sea-level" } } }),
      };
    }));
    const regions = shown.map(({ sighting, track }) => regionOf(sighting, marked(sighting) || !!track && track.id === selected?.id));
    put("regions", ...regions.flatMap(region => region.ground));
    solids.set(layers.terrain ? regions.flatMap(region => region.air) : []);
    painting ||= requestAnimationFrame(paint);
  }

  /** Shared Geo features, the drawings only this device has, and what is being measured. A shape in someone's hand shows as it is now. */
  function shapes() {
    const { selected, layers, changing, tool } = useUi.getState(), { now } = useSketch.getState();
    const shared = usePicture.getState().features.map((f): Drawing & { own?: true } => changing?.id === f.id ? { ...f, ...changing } : f);
    const all = layers.features ? [...shared, ...useDrawings.getState().map(d => ({ ...d, own: true as const }))] : [];
    if (now && !now.id && tool?.kind !== "measure") all.push({ id: "", label: "", colour: "blue", geometry: now.geometry, own: true });
    const drawn = all.flatMap(({ id, label, colour, own, ...f }): Line[] => {
      const geometry = now?.id === id ? now.geometry : f.geometry;
      const properties = { id, label, color: featureColors[colour], selected: !id || selected?.id === id, held: now?.id === id, ...(own && { private: true }) };
      const outline: Line = { type: "Feature", properties, geometry: geometry as Line["geometry"] };
      if (geometry.type !== "Polygon") return [outline];
      return [outline, { type: "Feature", properties: { ...properties, middle: true }, geometry: { type: "Point", coordinates: at(middleOf(geometry)) } }];
    });
    const measuring = now?.geometry.type === "LineString" && tool?.kind === "measure" ? [now.geometry.coordinates.map(point => pointOf(point))] : [];
    const measured = [...useMeasured.getState(), ...measuring].flatMap(points => points.slice(1).map((end, i): Line => ({
      ...lineOf([points[i], end]), properties: { private: true, selected: true, color: "#ffffff", label: points.length > 2 ? distance(metres(points[i], end)) : "" },
    })));
    put("features", ...drawn, ...measured);
  }

  /** The selected symbol is drawn, and clicked, above everything it overlaps. */
  function lift() {
    map.setLayoutProperty("rl:icons", "symbol-sort-key", ["case", ["==", ["get", "_rl_feature_id"], useUi.getState().selected?.id ?? ""], 1, 0]);
  }
  /** The offline area, or the box being dragged for a new one. */
  function offline() {
    const { boxing, box, layers } = useUi.getState();
    const area = boxing ? box : layers.offline ? usePicture.getState().area?.outline : undefined;
    put("offline", ...(area ? [{ type: "Feature" as const, properties: {}, geometry: { type: "Polygon" as const, coordinates: [cornersOf(area).map(at)] } }] : []));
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
  openDrawing(viewport, camera.uncover);
  shapes();
  reports();
  lift();
  offline();

  // The maps on the other screens are this same map. The map screen gets its own view back when it opens again.
  let view = saved && JSON.parse(saved);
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
    const stage = container.parentElement!;
    const cut = ({ left, right, bottom = old.bottom ?? now.bottom }: Window) => `inset(0px ${right}px ${bottom}px ${left}px)`;
    const start = reshaping?.playState === "running" ? getComputedStyle(stage).clipPath : cut(old);
    reshaping = stage.animate([{ clipPath: start, zIndex: 5 }, { clipPath: cut(now), zIndex: 5 }], { duration: takes, easing });
  }
  /** Keeps the map's own buttons and credits inside the part that shows. Says whether that part changed. */
  let sides = "";
  function fit() {
    const { style } = container.parentElement!, old = sides;
    sides = document.querySelector(".hole") ? Object.entries(covered()).map(([side, pixels]) => `--${side}: ${pixels}px`).join("; ") : "";
    style.cssText = sides;
    return sides !== old;
  }
  const watch = new ResizeObserver(() => { if (fit() && on === "home") frameAll(0); });

  useMotion.subscribe((now, old) => {
    moved();
    const joined = Object.keys(now).length > Object.keys(old).length;
    if (joined && (on === "home" || on === "map" && !view)) frameAll();
  });
  // Reports and ground heights come in bursts. One redraw covers all that came since the last frame.
  let due = 0;
  const later = () => { due ||= requestAnimationFrame(() => { due = 0; selection(); }); };
  useTrails.subscribe((now, old) => {
    const { selected } = useUi.getState();
    if (selected && now[selected.id] !== old[selected.id]) later();
  });
  useSeen.subscribe(later);
  useSeen.subscribe(reports);
  useReports.subscribe(reports);
  useReports.subscribe(later);
  useHeights.subscribe(later);
  for (const store of [useDrawings, useMeasured, useSketch]) store.subscribe(shapes);
  usePicture.subscribe((now, old) => {
    if (now.run !== old.run) {
      shown.clear();
      placed.clear();
      reached = undefined;
      moved();
    }
    if (now.assets !== old.assets || now.tasks !== old.tasks) later();
    if (now.features !== old.features) shapes();
    if (now.area !== old.area) offline();
  });
  useUi.subscribe((now, old) => {
    if (now.screen !== old.screen) leaving = windowOf(old);
    if (now.layers !== old.layers) show();
    if (now.follow !== old.follow) {
      if (!now.follow) camera.land();
      chasing = !!now.follow;
      // While following, the wheel zooms on the Asset. Zooming on the pointer would drag the map off it and snap back.
      map.scrollZoom.disable();
      map.scrollZoom.enable(now.follow ? { around: "center" } : undefined);
      moved();
    }
    if (now.selected !== old.selected) lift();
    if (now.selected !== old.selected || now.at !== old.at || now.draft !== old.draft || now.picking !== old.picking || now.tool !== old.tool || now.layers !== old.layers) selection();
    if (now.selected !== old.selected || now.changing !== old.changing || now.layers !== old.layers) shapes();
    if (now.order !== old.order) later();
    if (now.selected !== old.selected || now.seen !== old.seen) reports();
    if (now.boxing !== old.boxing || now.box !== old.box || now.layers !== old.layers) offline();
    if (now.boxing !== old.boxing) map.getCanvas().style.cursor = now.boxing ? "crosshair" : "";
  });
  function settle() {
    const { lng, lat } = map.getCenter().wrap();
    useZone.setState(tzlookup(lat, lng), true);
  }
  settle();
  map.on("moveend", () => {
    if (camera.moving()) return;
    settle();
    const { lng, lat } = map.getCenter();
    if (on !== "map" && on !== "system") return;
    view = { center: [lng, lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), padding: map.getPadding() };
    localStorage.setItem("atlas-camera", JSON.stringify(view));
  });
  // Names fade in and out while the view moves. At rest a fade would redraw the whole map over and over, because some report
  // always just arrived. MapLibre only takes this setting when it starts, and Ridgeline does not pass it on.
  const fading = map as unknown as { _fadeDuration: number };
  let rest: ReturnType<typeof setTimeout> | undefined;
  fading._fadeDuration = 0;
  map.on("move", () => {
    if (!camera.moving() && !map.isMoving()) return;
    fading._fadeDuration = 300;
    clearTimeout(rest);
    rest = setTimeout(() => { fading._fadeDuration = 0; }, 400);
  });
  map.on("dragstart", () => useUi.setState({ follow: undefined }));

  // The trail answers the pointer. Hover reads it, a click pins that moment.
  const tip = document.createElement("div");
  tip.className = "trail-tip";
  tip.hidden = true;
  container.append(tip);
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
    const { x, y } = map.project(at(fix));
    tip.style.transform = `translate(${x}px, ${y}px)`;
    tip.dataset.text = clock(fix.time) + "   " + speed(fix.speed);
  });
  map.on("mouseout", () => { tip.hidden = true; });

  // While choosing the offline area, a drag draws its box and leaves the map where it is.
  let corner: Point | undefined;
  map.on("mousedown", event => {
    if (!useUi.getState().boxing || event.originalEvent.button !== 0) return;
    event.preventDefault();
    corner = pointOf(event.lngLat.toArray());
  });
  map.on("mousemove", ({ lngLat: { lat, lng } }) => {
    if (corner) useUi.setState({ box: { west: Math.min(corner.longitude, lng), east: Math.max(corner.longitude, lng), south: Math.min(corner.latitude, lat), north: Math.max(corner.latitude, lat) } });
  });
  map.on("mouseup", () => { corner = undefined; });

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
    const [hit] = features;
    const group = hit && viewport.getGroupName(hit.id);
    const target = onSelected(point) ?? (hit && { type: group === "sightings" ? "sighting" : group === "tracks" ? "track" : "asset", id: hit.id });
    if (target) {
      select(target);
      if (screen === "map") camera.uncover(point);
      return;
    }
    const fix = onTrail({ point, lngLat });
    if (fix) return useUi.setState({ at: fix.time });
    const shape = map.queryRenderedFeatures([point.x, point.y], { layers: ["feature-point", "feature-name", "feature-point-name", "feature-line-name", "feature-reach"] })
      .find(({ properties }) => properties.id); // A measurement only shows its distance.
    if (shape || screen === "map") select(shape && { type: shape.properties.private ? "drawing" : "feature", id: shape.properties.id });
    if (shape && screen === "map") camera.uncover(point);
  });
  viewport.on("doubleclick", ({ features: [hit] }) => {
    const position = hit && where(hit.id, performance.now());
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
  const closest = trail.reduce((least, f) => Math.min(least, metres(f, point)), Infinity);
  return trail.findLast(f => metres(f, point) <= closest + 6)!;
}
