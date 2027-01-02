// Drawing, changing and measuring on the ground. Ridgeline handles the corners. What comes out goes to drawings.ts.
import { Marker, type DataDrivenPropertyValueSpecification, type ExpressionSpecification, type LineLayerSpecification, type SymbolLayerSpecification } from "maplibre-gl";
import { attachDrawing, shapeGeometry, type Viewport } from "ridgeline-map";
import { usePicture } from "../core";
import { change, featureColors, finish, geometry as drawingGeometry, useDrawings, useMeasured, useSketch, type Drawing, type Geometry } from "../drawings";
import { degrees, distance } from "../format";
import { lngLat, areaOf, bearing, lengthOf, metres, middleOf, point, segments, type Point } from "../geo";
import { size } from "../sightings";
import { useUi, type Selected } from "../ui";
import { byField, lineOf, round, type Layers, type Line } from "./layers";

export function openDrawing(viewport: Viewport, { map, flat, under, sources }: Layers, uncover: (spot: { x: number; y: number }) => void) {
  const put = sources("features");
  const shape = (type: string): ExpressionSpecification => ["==", ["geometry-type"], type];
  // An area carries its name on one extra point in its middle. On the outline itself the name repeats in every tile.
  const spot: ExpressionSpecification = ["all", shape("Point"), ["!", ["has", "middle"]]];
  const wide = (idle: number): DataDrivenPropertyValueSpecification<number> => ["case", ["get", "selected"], idle * 2, idle];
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

  /** Shared Geo features, the drawings only this device has, and what is being measured. A shape in someone's hand shows as it is now. */
  function shapes() {
    const { selected, layers, changing, tool } = useUi.getState(), { now } = useSketch.getState();
    const shared = usePicture.getState().features.map((f): Drawing & { own?: true } => changing?.id === f.id ? { ...f, ...changing } : f);
    const all = layers.features ? [...shared, ...useDrawings.getState().map(d => ({ ...d, own: true as const }))] : [];
    if (now && !now.id && tool?.kind !== "measure") all.push({ id: "", label: "", colour: "blue", geometry: now.geometry, own: true });
    const drawn = all.flatMap(({ id, label, colour, own, ...f }): Line[] => {
      const geometry = now?.id === id ? now.geometry : f.geometry;
      const properties = { id, label, color: featureColors[colour], selected: !id || selected?.id === id, held: now?.id === id, ...(own && { private: true }) };
      const outline: Line = { type: "Feature", properties, geometry };
      if (geometry.type !== "Polygon") return [outline];
      return [outline, { type: "Feature", properties: { ...properties, middle: true }, geometry: { type: "Point", coordinates: lngLat(middleOf(geometry)) } }];
    });
    const measuring = now?.geometry.type === "LineString" && tool?.kind === "measure" ? [now.geometry.coordinates.map(point)] : [];
    const measured = [...useMeasured.getState(), ...measuring].flatMap(points => segments(points).map(([start, end]): Line => ({
      ...lineOf([start, end]), properties: { private: true, selected: true, color: "#ffffff", label: points.length > 2 ? distance(metres(start, end)) : "" },
    })));
    put("features", ...drawn, ...measured);
  }
  edit(viewport, uncover);
  shapes();
  for (const store of [useDrawings, useMeasured, useSketch]) store.subscribe(shapes);
  usePicture.subscribe(p => p.features, shapes);
  useUi.subscribe(u => [u.selected, u.changing, u.layers], shapes, byField);

  return function onShape(point: { x: number; y: number }): Selected | undefined {
    const shape = map.queryRenderedFeatures([point.x, point.y], { layers: ["feature-point", "feature-name", "feature-point-name", "feature-line-name", "feature-reach"] })
      .find(({ properties }) => properties.id); // A measurement only shows its distance.
    const id: unknown = shape?.properties.id;
    if (typeof id === "string") return { type: shape?.properties.private ? "drawing" : "feature", id };
  };
}

function edit(viewport: Viewport, uncover: (spot: { x: number; y: number }) => void) {
  const { map, container } = viewport;
  const placing = () => { const { tool } = useUi.getState(); return tool && tool.kind !== "Point" ? tool : undefined; };
  const drawn = (id: string) => useDrawings.getState().find(d => d.id === id) ?? usePicture.getState().features.find(f => f.id === id);
  // The shapes live in the Interface, so Ridgeline's editor asks here instead of in its own list. It has no need to hear
  // about moving Assets either, which would make it start its preview over with every report.
  const editor = attachDrawing({
    ...viewport,
    on: (event, listener) => event === "datachange" ? () => {} : viewport.on(event, listener),
    getFeature(id) { const found = drawn(id); return found && { type: "Feature", id, properties: {}, geometry: found.geometry }; },
    getStyle: () => ({}),
    // A private drawing can be changed as soon as it is selected, so the rest of the map keeps answering clicks.
    acquireInteraction: owner => placing() || useUi.getState().changing ? viewport.acquireInteraction(owner) : () => {},
  }, {
    visualFeedback: false, snapping: { vertices: false },
    createFeature: () => ({ id: crypto.randomUUID(), properties: {} }),
    submit: () => ({ accepted: true }),
  });
  // The page draws the shape itself, in the same way as the ones that are done.
  for (const id of ["rl:draft-fill", "rl:draft-line", "rl:draft-points", "rl:draft-label", "rl:draft-active-segment"]) map.setLayoutProperty(id, "visibility", "none");

  let open: ReturnType<typeof placing> | string; // The tool in use, or the ID of the drawing being changed.
  function sync() {
    const { tool, selected, changing, sending } = useUi.getState();
    container.dataset.sending = String(!!sending);
    const next = tool ? placing() : changing?.id ?? (selected?.type === "drawing" ? selected.id : undefined);
    if (next === open) return;
    open = undefined;
    if (editor.getState().draft) editor.cancel();
    open = next;
    if (typeof next === "string") editor.edit(next);
    else if (next) {
      editor.start(next.kind === "Polygon" ? "polygon" : "line");
      if (next.from) editor.addPoint(lngLat(next.from));
    }
    container.dataset.placing = String(!!placing());
  }
  // Another tab moved a corner. The editor goes on from there, or it would put the old shape back.
  useDrawings.subscribe(all => {
    const { draft } = editor.getState(), stored = draft && !draft.placing && all.find(d => d.id === draft.feature.id);
    if (stored && JSON.stringify(stored.geometry) !== JSON.stringify(shapeGeometry(draft.shape))) { open = undefined; editor.cancel(); sync(); }
  });

  /** The size of the shape in hand, beside the pointer. */
  const tip = new Marker({ element: chip(), anchor: "left", offset: [14, 0] });
  function show() {
    const { draft, validation } = editor.getState(), shape = editor.getPreview();
    const line = shape && "vertices" in shape ? shape.vertices : undefined;
    if (!draft || !shape || line && line.length < 2) { tip.remove(); return useSketch.setState({ now: undefined }); }
    const geometry = drawingGeometry.parse(shape.kind === "polygon" && shape.vertices.length < 3
      ? { type: "LineString", coordinates: line } : shapeGeometry(shape));
    useSketch.setState({ now: draft.placing ? { geometry } : { id: draft.feature.id, geometry, crossed: !!validation } });
    if (!draft.placing || !line) return void tip.remove();
    tip.getElement().replaceChildren(...sayings(geometry));
    tip.setLngLat(line.at(-1)!).addTo(map);
  }
  editor.onPreview(show);
  editor.onChange(() => {
    const { draft } = editor.getState();
    if (!draft && open) { // Escape, pressed on the map.
      const { selected, select } = useUi.getState();
      open = undefined;
      useUi.setState({ tool: undefined, changing: undefined });
      if (selected?.type === "drawing") select();
    }
    if (draft && !draft.placing && useDrawings.getState().some(d => d.id === draft.feature.id)) change(draft.feature.id, { geometry: drawingGeometry.parse(shapeGeometry(draft.shape)) });
  });

  /** Ends the line or area, once it has enough corners. */
  function done() {
    const { draft } = editor.getState(), tool = placing();
    if (!tool || !draft || !("vertices" in draft.shape) || draft.shape.vertices.length < (tool.kind === "Polygon" ? 3 : 2)) return;
    const geometry = drawingGeometry.parse(shapeGeometry(draft.shape)), last = draft.shape.vertices.at(-1)!;
    useUi.setState({ tool: undefined });
    if (tool.kind === "measure") return useMeasured.setState(all => [...all, draft.shape.kind === "line" ? draft.shape.vertices.map(point) : []], true);
    finish(geometry);
    uncover(map.project(last));
  }
  // A click on a corner that is already there ends the shape. The second half of a double-click always is one.
  let pressed = { x: 0, y: 0 };
  const corner = (event: Event) => placing() && event.target instanceof Element && event.target.closest(".rl-drawing-handle");
  container.addEventListener("pointerdown", event => { pressed = event; }, true);
  container.addEventListener("click", event => { if (corner(event) && Math.hypot(event.x - pressed.x, event.y - pressed.y) < 4) done(); }, true);
  addEventListener("keydown", event => {
    if (!open || useUi.getState().sending || event.target instanceof Element && event.target.closest("input, textarea")) return;
    const back = placing() && event.key === "Backspace";
    if (placing() && event.key === "Enter") done();
    if (!back && !((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z")) return;
    event.preventDefault();
    if (event.shiftKey && !back) editor.redo();
    else editor.undo();
  });

  // Each measurement keeps its distance at its end, with a button to clear it away.
  const chips = new Map<Point[], Marker>();
  useMeasured.subscribe(all => {
    for (const [points, marker] of chips) if (!all.includes(points)) { marker.remove(); chips.delete(points); }
    for (const points of all) if (!chips.has(points)) {
      const element = chip(), close = document.createElement("button");
      close.title = "Remove";
      close.textContent = "×";
      close.onclick = event => { event.stopPropagation(); useMeasured.setState(all => all.filter(p => p !== points), true); };
      element.append(...sayings({ type: "LineString", coordinates: points.map(lngLat) }).slice(0, points.length > 2 ? 1 : 2), close);
      chips.set(points, new Marker({ element, anchor: "left", offset: [10, 0] }).setLngLat(lngLat(points.at(-1)!)).addTo(map));
    }
  });
  useUi.subscribe(sync);
  sync();
}

function chip() {
  const element = document.createElement("div");
  element.className = "size-chip";
  return element;
}
/** How big it is, then its direction, or its last stretch once it has more than one. */
function sayings(geometry: Geometry | { type: "LineString"; coordinates: [number, number][] }) {
  const say = (tag: string, text: string) => Object.assign(document.createElement(tag), { textContent: text });
  if (geometry.type === "Polygon") return [say("b", size(areaOf(geometry.coordinates)))];
  if (geometry.type === "Point") return [];
  const from = point(geometry.coordinates.at(-2)!), to = point(geometry.coordinates.at(-1)!);
  const stretch = geometry.coordinates.length > 2 ? "+ " + distance(metres(from, to)) + " at " : "";
  return [say("b", distance(lengthOf(geometry.coordinates))), say("span", stretch + degrees(bearing(from, to)))];
}
