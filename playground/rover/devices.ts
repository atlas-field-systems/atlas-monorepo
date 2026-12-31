import type { Declaration, AssetEnd } from "@atlas-field-systems/gateway/sdk";
import { isReport, type Observation } from "@atlas-field-systems/protocol";
import type { AtRover, Rover } from "../model.ts";

export function declaration({ type = "rover", route, name }: Rover): Declaration {
  if (type === "sensor")
    return {
      name,
      description: {
        type,
        reports: ["position", "battery", "camera", "observation"],
        commands: [],
        settings: [],
        limits: {},
      },
      availableCommands: [],
    };
  const aircraft = type === "quadcopter";
  return {
    name,
    description: {
      type,
      reports: ["position", "setting", "battery"],
      commands: aircraft ? ["move-to", "return-home", "takeoff", "land"] : ["move-to", "return-home"],
      settings: ["pause"],
      limits: aircraft ? { maxAltitude: route[0].altitude! + 150 } : {},
    },
    availableCommands: aircraft ? ["takeoff"] : ["move-to", "return-home"],
  };
}

// A camera sighting starts a new thread. Radar follows a single aircraft across reports.
export function sighting(
  state: AtRover,
  sensor: "camera" | "radar",
  confidence: number,
  link: Pick<AssetEnd, "assignment" | "nextThread">,
) {
  const origin = state.position;
  const base = {
    report: "observation" as const,
    sourceId: link.assignment.assetId,
    observedAt: new Date().toISOString(),
    sensor,
    confidence,
  };
  const report: Observation =
    sensor === "camera"
      ? {
          ...base,
          thread: link.nextThread(),
          classification: { kind: "other" },
          note: "Beacon",
          location: {
            form: "bearing",
            origin,
            bearing: 90,
            elevation: state.elevation ?? -45,
            maxRange: 500,
            uncertainty: { bearingError: 3, elevationError: 5 },
          },
        }
      : {
          ...base,
          thread: state.radarThread ?? link.nextThread(),
          classification: { kind: "aircraft" },
          velocity: { east: 3, north: 4 },
          location: {
            form: "bearing-range",
            origin,
            bearing: 180,
            distance: 500,
            uncertainty: { distanceError: 20, bearingError: 2 },
          },
        };
  return isReport(report) ? report : undefined;
}
