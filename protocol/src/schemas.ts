import type { JSONSchema7 } from "json-schema";

type Schema = JSONSchema7 & { prefixItems?: Schema[]; closedRing?: true };
type Field = Schema | boolean | { optional: Schema | boolean };
type Name = keyof Catalogue extends `${string}/${infer Definition}` ? Definition : never;

function ref(name: Name): Schema {
  return { $ref: "#/$defs/" + name };
}
const optional = (optional: Schema | boolean) => ({ optional });
const literal = (value: string): Schema => ({ const: value });
const pattern = (pattern: string): Schema => ({ type: "string", pattern });
const id = (prefix: string) => pattern("^" + prefix + "[0-9]+$");
const oneOf = (...oneOf: Schema[]): Schema => ({ oneOf });
const list = (items: Schema): Schema => ({ type: "array", items });
const unique = (items: Schema): Schema => ({ ...list(items), uniqueItems: true });
const dictionary = (additionalProperties: Schema): Schema => ({ type: "object", additionalProperties });

function object(fields: Record<string, Field>): Schema {
  const required: string[] = [];
  const properties: Record<string, Schema | boolean> = {};
  for (const [key, field] of Object.entries(fields)) {
    if (typeof field === "object" && "optional" in field) properties[key] = field.optional;
    else {
      required.push(key);
      properties[key] = field;
    }
  }
  return { type: "object", additionalProperties: false, ...(required.length && { required }), properties };
}

const text = ref("Text");
const timestamp = ref("Timestamp");
const boolean: Schema = { type: "boolean" };
const number: Schema = { type: "number" };
const nonnegative: Schema = { type: "number", minimum: 0 };
const inclination: Schema = { type: "number", minimum: -90, maximum: 90 };
const angle = ref("Angle");
const position = ref("Position");
const optionalText = optional(text);
const attribution = ref("Attribution");
const contact = ref("Contact");
const taskId = ref("TaskId");
const assetId = ref("AssetId");

const diagnostic = { description: text, value: ref("Value"), unit: optional(text) };
const settings = dictionary(ref("Setting"));
const fieldlink = { type: text, diagnostics: dictionary(ref("Diagnostic")) };
const gateway = { id: id("G"), name: text, assetIds: unique(assetId), contact, health: text };
const drawing = {
  label: text, note: optionalText, colour: { enum: ["red", "orange", "yellow", "green", "blue", "purple"] }, geometry: ref("Geometry"),
};
const setting = { setting: literal("pause"), value: boolean };
function report(kind: string, fields: Record<string, Field>) {
  return object({ report: literal(kind), measuredAt: timestamp, ...fields });
}
function execution(identity: Record<string, Schema>, ...states: string[]) {
  const reason: Schema = { type: "string", ...text, pattern: "\\S" };
  return oneOf(
    object({ ...identity, state: { enum: states }, eventTime: timestamp, reason: optionalText }),
    object({ ...identity, state: literal("failed"), eventTime: timestamp, reason }),
  );
}
const cancel = { cancelRequested: boolean };
const option = { name: text, label: text };
const coordinate = ref("Coordinate");
const ring = { ...list(coordinate), minItems: 4, closedRing: true } satisfies Schema;
const origin = position;
const bearingError = nonnegative, distanceError = nonnegative, altitudeError = optional(nonnegative);

// The field names are also the published paths. TypeScript checks references across folders.
class Catalogue {
  "shared/Text" = pattern("^[^\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]*$");
  "shared/Timestamp": Schema = { ...pattern("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$"), format: "date-time" };
  "shared/Value": Schema = { anyOf: [text, { type: ["number", "boolean"] }] };
  "shared/Attribution" = object({ createdBy: { type: "string", ...text, minLength: 1 }, createdAt: timestamp });
  "shared/Identity" = object({ id: { type: "string", minLength: 1 }, name: text });
  "shared/Contact" = object({ status: { enum: ["unknown", "yes", "no"] }, lastContactAt: optional(timestamp) });

  "position/Angle": Schema = { type: "number", minimum: 0, exclusiveMaximum: 360 };
  "position/Latitude" = inclination;
  "position/Longitude": Schema = { type: "number", minimum: -180, maximum: 180 };
  "position/Position" = object({ latitude: ref("Latitude"), longitude: ref("Longitude"), altitude: optional(number) });
  "position/Orientation" = object({ bearing: angle, elevation: number });
  "position/Velocity" = object({ east: number, north: number, up: optional(number), speedError: optional(nonnegative) });

  "geometry/Coordinate": Schema = { type: "array", prefixItems: [ref("Longitude"), ref("Latitude")], minItems: 2, maxItems: 2 };
  "geometry/Point" = object({ type: literal("Point"), coordinates: coordinate });
  "geometry/LineString" = object({ type: literal("LineString"), coordinates: { ...list(coordinate), minItems: 2 } });
  "geometry/Polygon" = object({ type: literal("Polygon"), coordinates: { ...list(ring), minItems: 1 } });
  "geometry/Geometry" = oneOf(ref("Point"), ref("LineString"), ref("Polygon"));
  "geometry/GeoFeature" = object({ id: id("M"), attribution, ...drawing });

  "locations/AreaUncertainty" = object({ boundaryError: nonnegative, altitudeError });
  "locations/PointUncertainty" = object({ latitudeError: nonnegative, longitudeError: nonnegative, altitudeError });
  "locations/RangeUncertainty" = object({ distanceError });
  "locations/BearingRangeUncertainty" = object({ bearingError, distanceError });
  "locations/BearingUncertainty" = object({ bearingError, elevationError: optional(false) });
  "locations/ElevationUncertainty" = object({ bearingError, elevationError: nonnegative });
  "locations/Uncertainty" = oneOf(
    ref("PointUncertainty"), ref("BearingUncertainty"), ref("ElevationUncertainty"),
    ref("BearingRangeUncertainty"), ref("RangeUncertainty"), ref("AreaUncertainty"),
  );
  "locations/Location" = oneOf(
    object({ form: literal("point"), position, uncertainty: ref("PointUncertainty") }),
    {
      ...object({ form: literal("bearing"), origin, bearing: angle, maxRange: nonnegative,
        elevation: optional(true), uncertainty: optional(true) }),
      oneOf: [
        { required: ["uncertainty"], properties: { elevation: false, uncertainty: ref("BearingUncertainty") } },
        { required: ["elevation", "uncertainty"], properties: { elevation: inclination, uncertainty: ref("ElevationUncertainty") } },
      ],
    },
    object({ form: literal("bearing-range"), origin, bearing: angle, distance: nonnegative, uncertainty: ref("BearingRangeUncertainty") }),
    object({ form: literal("range"), origin, distance: nonnegative, uncertainty: ref("RangeUncertainty") }),
    object({ form: literal("area"), geometry: ref("Polygon"), altitude: optional(number), uncertainty: ref("AreaUncertainty") }),
  );

  "observations/Affiliation": Schema = { enum: ["friendly", "hostile", "neutral", "unknown", "suspect"] };
  "observations/Classification" = oneOf(ref("AssetClassification"), ref("ObservationClassification"));
  "observations/ObservationClassification" = object({
    kind: { enum: ["person", "vehicle", "vessel", "aircraft", "animal", "other"] }, affiliation: optional(ref("Affiliation")),
  });
  "observations/Observation" = object({
    report: literal("observation"), sourceId: id("[AP]"), thread: { type: "integer", minimum: 1 }, observedAt: timestamp,
    classification: ref("ObservationClassification"),
    sensor: { enum: ["camera", "thermal", "radar", "rf", "acoustic", "lidar", "human", "other"] },
    location: ref("Location"), velocity: optional(ref("Velocity")),
    confidence: optional({ type: "number", minimum: 0, maximum: 1 }), note: optionalText,
  });

  "assets/AssetId" = id("A");
  "assets/AssetClassification" = object({ affiliation: optional(ref("Affiliation")), sidc: optional(pattern("^[0-9]{20}$")) });
  "assets/Availability" = unique(ref("CommandName"));
  "assets/CommandName": Schema = { enum: ["move-to", "takeoff", "return-home", "land"] };
  "assets/Command" = oneOf(
    object({ command: literal("move-to"), position }),
    object({ command: literal("takeoff"), altitude: optional(number) }),
    object({ command: literal("return-home") }),
    object({ command: literal("land") }),
  );
  "assets/AssetSetting" = object(setting);
  "assets/AssetReport" = oneOf(
    report("position", { position, heading: optional(angle) }),
    report("battery", { percentage: { type: "number", minimum: 0, maximum: 100 } }),
    report("camera", { orientation: ref("Orientation"), horizontalFov: nonnegative, verticalFov: nonnegative }),
    report("setting", setting),
  );
  "assets/Report" = oneOf(ref("AssetReport"), ref("Observation"));
  "assets/Description" = object({
    type: { enum: ["quadcopter", "fixed-wing", "rover", "sensor"] }, commands: ref("Availability"),
    reports: unique({ enum: ["position", "battery", "camera", "observation", "setting"] }),
    settings: unique(setting.setting), limits: object({ maxAltitude: optional(number) }),
    classification: optional(ref("AssetClassification")),
  });
  "assets/Asset" = object({
    id: assetId, name: text, description: ref("Description"), contact, catchingUp: boolean,
    availability: ref("Availability"), requestedSettings: object({ pause: optional(boolean) }),
    reports: list(ref("AssetReport")), wantedQueue: unique(taskId),
    queue: optional(ref("ConfirmedQueue")), running: optional(ref("RunningTask")),
  });

  "gateways/Diagnostic" = object(diagnostic);
  "gateways/Setting" = object({ ...diagnostic, requiresRestart: boolean });
  "gateways/Gateway" = object({ ...gateway, fieldlink: object(fieldlink) });
  "gateways/GatewayAdmin" = object({ ...gateway, fieldlink: object({ ...fieldlink, settings }), settings });

  "objects/ObjectMetadata" = object({ id: id("F"), name: text, attribution, note: optionalText });

  "tasks/TaskId" = id("T");
  "tasks/Task" = object({ id: taskId, assetId, attribution, action: ref("Command"), execution: ref("Execution") });
  "tasks/Execution" = execution(cancel, "pending", "queued", "running", "done", "cancelled");
  "tasks/TaskUpdate" = execution({ taskId }, "running", "done", "cancelled");
  "tasks/RunningTask" = object({ taskId, state: literal("running"), eventTime: timestamp, reason: optionalText });
  "tasks/ConfirmedQueue" = object({ effectiveAt: timestamp, taskIds: unique(taskId) });

  "plugins/PluginId" = id("P");
  "plugins/Plugin" = object({ id: ref("PluginId"), name: text, contact, pluginJobTypes: list(ref("PluginJobType")) });
  "plugins/PluginJob" = object({
    id: id("J"), pluginId: ref("PluginId"), attribution, type: text, target: ref("PluginJobTarget"),
    options: { type: "object", propertyNames: text, additionalProperties: { anyOf: [text, number] } },
    execution: ref("PluginJobExecution"), answer: optionalText, resultCount: { type: "integer", minimum: 0 },
  });
  "plugins/PluginJobExecution" = execution(cancel, "pending", "running", "done", "cancelled");
  "plugins/PluginJobTarget" = oneOf(ref("Polygon"), ref("Point"), id("[AM]"), pattern("^[AP][0-9]+\\.[0-9]+$"));
  "plugins/PluginJobType" = object({
    type: text, label: text, mode: { enum: ["once", "ongoing"] },
    target: { enum: ["area", "point", "asset", "observation-thread", "geo-feature"] },
    options: list(ref("PluginOption")),
  });
  "plugins/PluginOption" = oneOf(
    object({ kind: literal("text"), ...option, default: text }),
    object({ kind: literal("number"), ...option, default: number }),
    {
      ...object({ kind: literal("choice"), ...option, choices: { ...unique(text), minItems: 1 }, default: text }),
      required: ["kind", "name", "label", "default", "choices"],
    },
  );
  "plugins/WorkingResult" = object(drawing);
}
export const schemas: Record<keyof Catalogue, Schema> = new Catalogue();
