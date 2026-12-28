import checks from "./dist/checks.js";

import requestChecks from "./dist/request-checks.js";

const validators = new Map(requestChecks.map(([type, name]) => [type, checks[name]]));

export function invalidRequest(input) {
  const check = validators.get(input?.type);
  if (!check || check(input)) return "Invalid request";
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
