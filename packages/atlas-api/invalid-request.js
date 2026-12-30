import checks from "./dist/checks.js";

import requestChecks from "./dist/request-checks.js";

const validators = new Map(requestChecks.map(([type, name]) => [type, checks[name]]));

function explain(input, error) {
  if (error.params.additionalProperty) return "Remove the extra input and try again.";
  const field = error.params.missingProperty ?? error.instancePath.split("/").at(-1);
  if (input.type === "command") {
    if (field === "latitude") return "Enter a latitude between -90° and 90°.";
    if (field === "longitude") return "Enter a longitude between -180° and 180°.";
    if (field === "altitude") return "Enter the altitude in meters above sea level.";
    if (field === "position") return "Choose a destination.";
    if (field === "assetId") return "Choose an Asset in this Run.";
    return "Choose a Command and check its inputs.";
  }
  if (input.type === "reorder") return "Include each Task in the queue once.";
  if (input.type === "selectArea") return "Choose a rectangle inside the map.";
  if (input.type === "createFeature" || input.type === "replaceFeature") {
    if (field === "label") return "Give the drawing a label.";
    if (field === "colour") return "Choose a colour from the list.";
    return "Check the drawing and its coordinates.";
  }
  return "Check the request details and try again.";
}

export function invalidRequest(input, forOperator = false) {
  const check = validators.get(input?.type);
  if (!check || check(input))
    return forOperator ? "Core does not recognize this request." : "Invalid request";
  if (forOperator) return explain(input, check.errors[0]);
  const error = check.errors[0];
  const path = error.instancePath
    .split("/")
    .slice(1)
    .map((field) => field.replaceAll("~1", "/").replaceAll("~0", "~"));
  let value = input;
  for (const field of path) value = value[field];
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
