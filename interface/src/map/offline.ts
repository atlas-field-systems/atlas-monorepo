import { usePicture } from "../core";
import { lngLat, point as pointOf, type Point } from "../geo";
import { useUi, type Outline as Box } from "../ui";
import { byField, type Layers } from "./layers";

export const cornersOf = ({ west, east, south, north }: Box): Point[] =>
  ([[south, west], [south, east], [north, east], [north, west], [south, west]] as const).map(([latitude, longitude]) => ({ latitude, longitude }));

export function openOffline({ map, flat, sources }: Layers) {
  const put = sources("offline");
  map.addLayer({ id: "offline-fill", type: "fill", source: "offline", paint: { "fill-color": "#e8ecec", "fill-opacity": 0.06 } }, flat);
  map.addLayer({ id: "offline", type: "line", source: "offline", paint: { "line-color": "#e8ecec", "line-width": 1.5, "line-dasharray": [4, 3] } }, flat);

  /** The offline area, or the box being dragged for a new one. */
  function offline() {
    const { boxing, layers } = useUi.getState();
    const area = boxing ? boxing.outline : layers.offline ? usePicture.getState().area?.outline : undefined;
    put("offline", ...(area ? [{ type: "Feature" as const, properties: {}, geometry: { type: "Polygon" as const, coordinates: [cornersOf(area).map(lngLat)] } }] : []));
  }
  offline();
  usePicture.subscribe(p => p.area, offline);
  useUi.subscribe(u => [u.boxing, u.layers], offline, byField);

  // While choosing the offline area, a drag draws its box and leaves the map where it is.
  let corner: Point | undefined;
  map.on("mousedown", event => {
    if (!useUi.getState().boxing || event.originalEvent.button !== 0) return;
    event.preventDefault();
    corner = pointOf(event.lngLat.toArray());
  });
  map.on("mousemove", ({ lngLat: { lat, lng } }) => {
    if (!corner || !useUi.getState().boxing) return;
    const outline = {
      west: Math.min(corner.longitude, lng), east: Math.max(corner.longitude, lng),
      south: Math.min(corner.latitude, lat), north: Math.max(corner.latitude, lat),
    };
    useUi.setState({ boxing: { outline } });
  });
  map.on("mouseup", () => { corner = undefined; });
}
