import { setImmediate } from "node:timers/promises";
import GeoJSONReader from "jsts/org/locationtech/jts/io/GeoJSONReader.js";
import IsValidOp from "jsts/org/locationtech/jts/operation/valid/IsValidOp.js";
import PointLocation from "jsts/org/locationtech/jts/algorithm/PointLocation.js";
import Point from "jsts/org/locationtech/jts/geom/Coordinate.js";
import BufferOp from "jsts/org/locationtech/jts/operation/buffer/BufferOp.js";
import geodesic from "geographiclib-geodesic";
import type { Coordinate, Geometry, Location, Position, Region } from "@atlas-field-systems/api";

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

export function validGeometry(geometry: Geometry) {
  return geometry.type === "Point" || IsValidOp.isValid(new GeoJSONReader().read(geometry));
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
    if (!validGeometry(geometry)) return;
    const vertical = height(altitude, uncertainty.altitudeError);
    if (!uncertainty.boundaryError) return { height: vertical, outline: geometry };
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
      new GeoJSONReader().read({ type: "Polygon", coordinates }),
      uncertainty.boundaryError,
      32,
    );
    // A surviving hole lies inside an original hole. A newly sealed bay does not.
    const holes = coordinates.slice(1).map((ring) => ring.map(([x, y]) => new Point(x, y)));
    const rings: Point[][] = [expanded.getExteriorRing().getCoordinates()];
    for (let i = 0; i < expanded.getNumInteriorRing(); i++) {
      const ring = expanded.getInteriorRingN(i).getCoordinates();
      if (holes.some((hole) => PointLocation.isInRing(ring[0], hole))) rings.push(ring);
    }
    const outline = rings.map((ring) =>
      ring
        .reverse()
        .map(({ x, y }) =>
          offset({ longitude, latitude }, Math.atan2(x, y) / radians, Math.hypot(x, y)),
        ),
    );
    return {
      height: vertical,
      outline: { type: "Polygon", coordinates: outline as Region["outline"]["coordinates"] },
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
  const angles = bearings(location.form === "range" ? 0 : location.bearing, margin);
  function arc(radius: number) {
    return angles.map((angle) => offset(origin, angle, radius));
  }
  if (margin === 180) {
    const rings = [arc(outer)];
    if (inner > 0) rings.push(arc(inner).reverse());
    for (const ring of rings) ring[ring.length - 1] = ring[0];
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

function bearings(bearing: number, margin: number) {
  const start = margin === 180 ? 0 : bearing + margin;
  const steps = Math.max(2, Math.ceil(2 * margin));
  // Decreasing compass bearings wind the exterior counterclockwise.
  return Array.from({ length: steps + 1 }, (_, i) => start - (i * 2 * margin) / steps);
}

export type HeightAt = (
  point: Pick<Position, "latitude" | "longitude">,
) => Promise<number | undefined>;

function slope(degrees: number) {
  return Math.tan((Math.max(-90, Math.min(90, degrees)) * Math.PI) / 180);
}

// Between samples the ground is a line z = m*x + b relative to the sensor.
// Clip its visible part to the two elevation limits and the range circle.
function visibleGround(
  start: number,
  end: number,
  z0: number,
  z1: number,
  lower: number,
  upper: number,
  range: number,
) {
  const m = (z1 - z0) / (end - start);
  const b = z0 - m * start;
  const scale = 1 + m * m;
  const discriminant = scale * range * range - b * b;
  if (discriminant < 0) return;
  const root = Math.sqrt(discriminant);
  const near = Math.max(start, (-m * b - root) / scale, m > lower ? -b / (m - lower) : 0);
  const far = Math.min(end, (-m * b + root) / scale, m > upper ? -b / (m - upper) : end);
  if (near <= far) return { near, far };
}

export async function terrainRegion(
  location: Extract<Location, { form: "bearing" }>,
  heightAt: HeightAt,
  signal: AbortSignal,
): Promise<Region | undefined> {
  const { origin, maxRange } = location;
  const centre: Coordinate = [origin.longitude, origin.latitude];
  async function sample([longitude, latitude]: Coordinate) {
    try {
      return await heightAt({ longitude, latitude });
    } catch {
      return undefined;
    }
  }
  const ground = await sample(centre);
  if (ground === undefined) return;
  const altitude = origin.altitude ?? ground;
  const margin = Math.min(180, location.uncertainty.bearingError);
  const cone =
    location.elevation === undefined
      ? undefined
      : {
          lower: slope(location.elevation - location.uncertainty.elevationError),
          upper: slope(location.elevation + location.uncertainty.elevationError),
        };
  const inner: Coordinate[] = [];
  const ring: Coordinate[] = cone || margin === 180 ? [] : [centre];
  let changed = false;
  let samples = 0;
  for (const angle of bearings(location.bearing, margin)) {
    let previous = ground;
    let horizon = -Infinity;
    let near: number | undefined;
    let far: number | undefined;
    let range = ground > altitude ? 0 : maxRange;
    for (let start = 0; start < range; start += 10) {
      // Cached heights can resolve without yielding to incoming reports.
      if (++samples % 256 === 0) await setImmediate();
      if (signal.aborted) return;
      const end = Math.min(start + 10, maxRange);
      const next = await sample(offset(origin, angle, end));
      if (next === undefined) return;
      if (cone) {
        const sight = (next - altitude) / end;
        const lower = Math.max(horizon, cone.lower);
        if (sight > horizon && sight >= lower) {
          const visible = visibleGround(
            start,
            end,
            previous - altitude,
            next - altitude,
            lower,
            cone.upper,
            maxRange,
          );
          if (visible) {
            near ??= visible.near;
            far = visible.far;
          }
        }
        horizon = Math.max(horizon, sight);
        if (horizon >= cone.upper) break;
      } else if (next > altitude) {
        range = start + ((altitude - previous) / (next - previous)) * (end - start);
        break;
      }
      previous = next;
    }
    if (cone) {
      if (near === undefined || far === undefined) continue;
      inner.push(offset(origin, angle, near));
      ring.push(offset(origin, angle, far));
      continue;
    }
    if (range < maxRange) changed = true;
    ring.push(range === 0 ? centre : offset(origin, angle, range));
  }
  if (cone) {
    if (!ring.length) return;
    ring.push(...inner.reverse(), ring[0]);
    // A single visible bearing still needs four coordinates for a closed ring.
    if (ring.length === 3) ring.push(ring[0]);
  } else {
    if (!changed) return;
    if (margin === 180) ring[ring.length - 1] = ring[0];
    else ring.push(centre);
  }
  return {
    height: "ground",
    outline: { type: "Polygon", coordinates: [ring as Region["outline"]["coordinates"][0]] },
  };
}
