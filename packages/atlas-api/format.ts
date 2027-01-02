// Keep the published schema byte-compatible with API 1, including its mixed array layout.
const expanded = new Set([
  "AssetRecord.required", "ManagementEvent.required", "ManagementSummary.required",
  "FeatureInput", "CreateFeatureRequest", "FeatureAccepted", "ReplaceFeatureRequest", "DeleteFeatureRequest",
  "DeletedFeature", "FeatureEvent", "OperationalFeature", "OperationalFeatureEvent", "FeatureHistory",
  "Upload", "ObjectAccepted", "ReplaceFileNoteRequest", "DeleteFileRequest", "DeletedObject",
  "OperationalObject", "FileEvent", "AttributedJob", "OperationalJob", "JobResults", "ReplaceJobResults",
  "JobResultsEntry", "JobResultsSummary",
]);
const inline = new Set([
  "Records.properties.objects", "Records.properties.area", "Records.properties.features",
  "Snapshot.properties.uploadToken", "Started.properties.area", "FeatureRecord",
  "MapProvidersReply.oneOf.0", "Request.oneOf.0", "Entry.oneOf.0", "Entry.oneOf.1", "Entry.oneOf.2",
  "ActivityEvent.oneOf.0", "ActivityEvent.oneOf.1", "ActivityEvent.oneOf.6.properties.measurement.properties.report",
]);
const shortFields = new Set([
  "AreaOutline", "OperatingArea", "SelectAreaRequest", "AreaSelected", "AreaUpdate", "GroundHeight",
  "SetMapProviders", "MapProvidersReply", "ProvidersSelected", "Refined", "SaveJobResultRequest",
]);

function print(value: unknown, path: string[], compact = false): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const array = Array.isArray(value);
  const [, name = "", ...tail] = path;
  const key = [name, ...tail].join(".");
  if (array && value.every(v => typeof v === "string") && !expanded.has(name) && !expanded.has(key))
    return "[" + value.map(v => JSON.stringify(v)).join(", ") + "]";
  const short = compact || inline.has(key) || (shortFields.has(name) && path.at(-2) === "properties");
  const indent = "  ".repeat(path.length);
  const start = short ? " " : "\n" + indent + "  ";
  const end = short ? " " : "\n" + indent;
  const fields = Object.entries(value).map(([field, child]) => {
    const item = print(child, [...path, field], short);
    return array ? item : JSON.stringify(field) + ": " + item;
  });
  const body = start + fields.join("," + start) + end;
  return array ? "[" + body + "]" : "{" + body + "}";
}

export const format = (schema: object) => print(schema, []) + "\n";
