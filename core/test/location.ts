import type { Location } from "@atlas-field-systems/api";

const flat = {
  form: "bearing",
  origin: { latitude: 0, longitude: 0 },
  bearing: 51,
  maxRange: 500,
  uncertainty: { bearingError: 4 },
} as const;
const uncertainty = { bearingError: 4, elevationError: 3 };
const angled: Location = { ...flat, elevation: -12, uncertainty };
// @ts-expect-error Elevation needs a margin.
const angleOnly: Location = { ...flat, elevation: -12 };
// @ts-expect-error The margin needs an elevation.
const marginOnly: Location = { ...flat, uncertainty };

function bearing(location: Location) {
  if (location.form === "bearing" && location.elevation !== undefined) {
    const margin: number = location.uncertainty.elevationError;
    return [location.bearing, location.elevation, margin];
  }
}
bearing(flat);
bearing(angled);
