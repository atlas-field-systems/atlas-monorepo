import checks from "./dist/checks.js";
import requestChecks from "./dist/request-checks.js";

const validators = new Map(requestChecks.map(([type, name]) => [type, checks[name]]));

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

function explain(type, { params, instancePath }) {
  if (params.additionalProperty) return "Remove the extra input and try again.";
  const field = params.missingProperty ?? instancePath.split("/").at(-1);
  if (type === "command") return command.get(field) ?? "Choose a Command and check its inputs.";
  if (type === "reorder") return "Include each Task in the queue once.";
  if (type === "selectArea") return "Choose a rectangle inside the map.";
  if (type === "createFeature" || type === "replaceFeature")
    return drawing.get(field) ?? "Check the drawing and its coordinates.";
  return "Check the request details and try again.";
}

export function invalidRequest(input, forOperator = false) {
  const check = validators.get(input?.type);
  if (!check || check(input))
    return forOperator ? "Core does not recognize this request." : "Invalid request";
  const error = check.errors[0];
  if (forOperator) return explain(input.type, error);
  const path = error.instancePath
    .split("/")
    .slice(1)
    .map((field) => field.replaceAll("~1", "/").replaceAll("~0", "~"));
  const value = path.reduce((object, key) => object[key], input);
  const { additionalProperty, missingProperty } = error.params;
  const field = path.join(".") || input.type;
  if (
    additionalProperty &&
    ["register", "availability", "command", "selectArea"].includes(input.type) &&
    checks.isRequestId(additionalProperty)
  )
    return `Unknown ${field} field ${additionalProperty}`;
  if (missingProperty) return `Missing ${field} field ${missingProperty}`;
  if (
    input.type === "register" &&
    ["enum", "const"].includes(error.keyword) &&
    checks.isRequestId(value)
  )
    return `Unknown ${field} value ${value}`;
  return `Invalid ${field}: ${error.message}`;
}
