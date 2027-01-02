import type { ErrorObject, ValidateFunction } from "ajv";

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object";
}

function kind(input: unknown) {
  return record(input) && typeof input.type === "string" ? input.type : "";
}

type Checks = ReadonlyMap<string, ValidateFunction>;

// A recognized type can prove success with one branch. Keep Ajv's full diagnostic on failure.
export function byType(checks: Checks, validate: ValidateFunction) {
  const check: { (input: unknown): boolean; errors?: ValidateFunction["errors"] } = input => {
    const ok = checks.get(kind(input))?.(input) || validate(input);
    check.errors = ok ? null : validate.errors;
    return ok;
  };
  return check;
}

const command = new Map([
  ["latitude", "Enter a latitude between -90° and 90°."],
  ["longitude", "Enter a longitude between -180° and 180°."],
  ["altitude", "Enter the altitude in meters above sea level."],
  ["position", "Choose a destination."],
  ["assetId", "Choose an Asset in this Run."],
]);
const drawing = new Map([
  ["label", "Give the drawing a label."],
  ["colour", "Choose a colour from the list."],
]);

type Issue = ErrorObject<string, { missingProperty?: string; additionalProperty?: string }>;
function explain(type: string, { params, instancePath }: Issue) {
  if (params.additionalProperty) return "Remove the extra input and try again.";
  const field = params.missingProperty ?? instancePath.split("/").at(-1) ?? "";
  if (type === "command") return command.get(field) ?? "Choose a Command and check its inputs.";
  if (type === "reorder") return "Include each Task in the queue once.";
  if (type === "selectArea") return "Choose a rectangle inside the map.";
  if (type === "createFeature" || type === "replaceFeature")
    return drawing.get(field) ?? "Check the drawing and its coordinates.";
  return "Check the request details and try again.";
}

export function diagnostics(validators: Checks, isId: (value: unknown) => value is string) {
  return function invalidRequest(input: unknown, forOperator = false) {
    const type = kind(input);
    const check = validators.get(type);
    if (!check || check(input))
      return forOperator ? "Core does not recognize this request." : "Invalid request";
    const error: Issue = check.errors![0]!;
    if (forOperator) return explain(type, error);
    const path = error.instancePath.split("/").slice(1).map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    const { additionalProperty, missingProperty } = error.params;
    const field = path.join(".") || type;
    if (["register", "availability", "command", "selectArea"].includes(type) && isId(additionalProperty))
      return `Unknown ${field} field ${additionalProperty}`;
    if (missingProperty) return `Missing ${field} field ${missingProperty}`;
    if (type === "register" && ["enum", "const"].includes(error.keyword)) {
      const value = path.reduce<unknown>((item, key) => record(item) ? item[key] : undefined, input);
      if (isId(value)) return `Unknown ${field} value ${value}`;
    }
    return `Invalid ${field}: ${error.message}`;
  };
}
