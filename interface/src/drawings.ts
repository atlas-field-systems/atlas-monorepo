// Drawings and measurements made on this device. Core knows nothing of a drawing until someone shares it.
import { keys } from "./keys";
import * as z from "zod/mini";
import { create } from "zustand";
import type { Feature } from "./core";
import { lngLat, type Point } from "./geo";
import { useUi } from "./ui";

export type Geometry = Feature["geometry"];
export type Look = Pick<Feature, "label" | "colour" | "note">;
export type Drawing = Look & { id: string; geometry: Geometry };
export const tools = {
  measure: { name: "Measure", action: "Measure distance", menu: "Measure from here", hint: "Click along the way. Double-click ends it." },
  Point: { name: "Point", action: "Draw a point", menu: "Add point here", hint: "Click where the point goes." },
  LineString: { name: "Line", action: "Draw a line", menu: "Draw line from here", hint: "Click along the line. Double-click ends it." },
  Polygon: { name: "Area", action: "Draw an area", menu: "Draw area from here", hint: "Click each corner. Double-click ends it." },
};
export type Tool = keyof typeof tools;

export const featureColors = { red: "#dc8074", orange: "#d59260", yellow: "#d3c275", green: "#82bd94", blue: "#7b9bda", purple: "#ac92db" } satisfies Record<Look["colour"], string>;
const key = "atlas-drawings";
// A private drawing can cross 180° in a repeated map. Protocol bounds apply when sharing.
const coordinate = z.tuple([z.number(), z.number()]);
const line = z.tuple([coordinate, coordinate], coordinate);
const ring = z.tuple([coordinate, coordinate, coordinate, coordinate], coordinate);
export const geometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: coordinate }),
  z.object({ type: z.literal("LineString"), coordinates: line }),
  z.object({ type: z.literal("Polygon"), coordinates: z.tuple([ring], ring) }),
]);
const drawings = z.array(z.object({
  id: z.string(), geometry, label: z.string(), note: z.optional(z.string()),
  colour: z.enum(keys(featureColors)),
}));
const kept = (): Drawing[] => drawings.parse(JSON.parse(localStorage.getItem(key) ?? "[]"));
/** Private drawings. This browser keeps them, also after the Run ends. */
export const useDrawings = create(kept);
const keep = (all: Drawing[]) => { useDrawings.setState(all, true); localStorage.setItem(key, JSON.stringify(all)); };
addEventListener("storage", e => { // Another tab changed them.
  if (e.key !== key) return;
  useDrawings.setState(kept(), true);
  const { selected, select } = useUi.getState();
  if (selected?.type === "drawing" && !useDrawings.getState().some(d => d.id === selected.id)) select();
});

function add(geometry: Geometry) {
  const all = useDrawings.getState(), name = tools[geometry.type].name, taken = all.map(d => d.label);
  let number = 1;
  while (taken.includes(name + " " + number)) number++;
  const id = crypto.randomUUID();
  keep([...all, { id, label: name + " " + number, colour: "blue", geometry }]);
  return id;
}
export const change = (id: string, fields: Partial<Drawing>) => keep(useDrawings.getState().map(d => d.id === id ? { ...d, ...fields } : d));
export const remove = (id: string) => keep(useDrawings.getState().filter(d => d.id !== id));

/** Measured distances, from corner to corner. They go when the page closes. */
export const useMeasured = create<Point[][]>(() => []);

/** The shape in hand while it is being placed or changed. A new one has no ID yet. */
type Sketch = { id?: string; geometry: Geometry; /** Core takes no outline that crosses itself. */ crossed?: boolean };
export const useSketch = create<{ now?: Sketch }>(() => ({}));

/** Keeps a finished drawing and opens it. */
export const finish = (geometry: Geometry) => useUi.getState().select({ type: "drawing", id: add(geometry) });
export const pointAt = (point: Point): Geometry => ({ type: "Point", coordinates: lngLat(point) });
/** Starts a drawing or a measurement, from a place if there is one. */
export function begin(kind: Tool, from?: Point) {
  const { screen, go } = useUi.getState();
  if (kind === "Point" && from) return finish(pointAt(from));
  const start = () => useUi.setState(({ layers }) => ({ tool: { kind, from }, changing: undefined, menu: undefined, picking: undefined, draft: undefined, layers: { ...layers, features: true } }));
  if (kind === "measure" && screen === "asset") start();
  else go("map", undefined, start);
}
