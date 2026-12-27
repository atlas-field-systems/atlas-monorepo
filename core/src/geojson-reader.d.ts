// JSTS 2.12.1's reader declaration references an undefined Geometry and
// requires a factory even though the reader supplies one by default.
export default class GeoJSONReader {
  read(polygon: {type: "Polygon"; coordinates: number[][][]}): object;
}
