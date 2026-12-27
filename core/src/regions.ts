import GeoJSONReader from "jsts/org/locationtech/jts/io/GeoJSONReader.js";
import IsValidOp from "jsts/org/locationtech/jts/operation/valid/IsValidOp.js";
import BufferOp from "jsts/org/locationtech/jts/operation/buffer/BufferOp.js";
import geodesic from "geographiclib-geodesic";
import type { Coordinate, Location, Position, Region } from "@atlas-field-systems/api";

const earth = geodesic.Geodesic.WGS84;
function offset(origin: Position, bearing: number, metres: number): Coordinate {
  const end = earth.Direct(origin.latitude, origin.longitude, bearing, metres);
  return [end.lon2!, end.lat2!];
}

function height(altitude?: number, error?: number): Region["height"] {
  return altitude === undefined || error === undefined
    ? "ground"
    : { minimum: altitude - error, maximum: altitude + error };
}

export function regionFor(location: Location): Region | undefined {
  if (location.form === "point") {
    const {
      position,
      uncertainty: { latitudeError, longitudeError, altitudeError },
    } = location;
    const [, south] = offset(position, 180, latitudeError);
    const [, north] = offset(position, 0, latitudeError);
    const [west] = offset(position, -90, longitudeError);
    const [east] = offset(position, 90, longitudeError);
    return {
      outline: {
        type: "Polygon",
        coordinates: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      },
      height: height(position.altitude, altitudeError),
    };
  }
  if (location.form === "area") {
    const { geometry, altitude, uncertainty } = location;
    const reader = new GeoJSONReader();
    if (!IsValidOp.isValid(reader.read(geometry))) return;
    // Work in metres on a local azimuthal equidistant projection.
    const [longitude, latitude] = geometry.coordinates[0][0];
    const radians = Math.PI / 180;
    const coordinates = geometry.coordinates.map((ring) =>
      ring.map(([lon, lat]) => {
        const { azi1, s12 } = earth.Inverse(latitude, longitude, lat, lon);
        const angle = azi1! * radians;
        return [s12! * Math.sin(angle), s12! * Math.cos(angle)];
      }),
    );
    const expanded = BufferOp.bufferOp(
      reader.read({ type: "Polygon", coordinates }),
      uncertainty.boundaryError,
      32,
    );
    // Keep only the outside so a pinched-off bay becomes solid.
    const shell: { x: number; y: number }[] = expanded.getExteriorRing().getCoordinates();
    const ring = shell
      .reverse()
      .map(({ x, y }) =>
        offset({ longitude, latitude }, Math.atan2(x, y) / radians, Math.hypot(x, y)),
      );
    return {
      height: height(altitude, uncertainty.altitudeError),
      outline: { type: "Polygon", coordinates: [ring as Region["outline"]["coordinates"][0]] },
    };
  }
  const { origin } = location;
  const margin = location.form === "range" ? 180 : Math.min(180, location.uncertainty.bearingError);
  const outer =
    location.form === "bearing"
      ? location.maxRange
      : location.distance + location.uncertainty.distanceError;
  const inner =
    location.form === "bearing"
      ? 0
      : Math.max(0, location.distance - location.uncertainty.distanceError);
  const start = location.form === "range" || margin === 180 ? 0 : location.bearing + margin;
  const steps = Math.max(2, Math.ceil(2 * margin));
  // Decreasing compass bearings wind the exterior counterclockwise.
  function arc(radius: number) {
    return Array.from({ length: steps + 1 }, (_, i) =>
      offset(origin, start - (i * 2 * margin) / steps, radius),
    );
  }
  if (margin === 180) {
    const rings = [arc(outer)];
    if (inner > 0) rings.push(arc(inner).reverse());
    return {
      height: "ground",
      outline: { type: "Polygon", coordinates: rings as Region["outline"]["coordinates"] },
    };
  }
  const ring = arc(outer);
  if (inner) ring.push(...arc(inner).reverse());
  else ring.unshift([origin.longitude, origin.latitude]);
  ring.push(ring[0]);
  return {
    height: "ground",
    outline: { type: "Polygon", coordinates: [ring as Region["outline"]["coordinates"][0]] },
  };
}
