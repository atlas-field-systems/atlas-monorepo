// Drawing, changing and measuring on the ground. Ridgeline handles the corners. What comes out goes to drawings.ts.
import { Marker } from "maplibre-gl";
import { attachDrawing, shapeGeometry, type Viewport } from "ridgeline-map";
import { usePicture } from "../core";
import { change, finish, geometry as drawingGeometry, useDrawings, useMeasured, useSketch, type Geometry } from "../drawings";
import { degrees, distance } from "../format";
import { lngLat, areaOf, bearing, lengthOf, metres, point, type Point } from "../geo";
import { size } from "../sightings";
import { useUi } from "../ui";


export function openDrawing(viewport: Viewport, uncover: (spot: { x: number; y: number }) => void) {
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
