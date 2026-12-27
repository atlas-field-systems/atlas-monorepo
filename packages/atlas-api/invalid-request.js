import checks from "./dist/checks.js";

// Use the matching schema so a different request branch cannot mask the bad field.
const validators = new Map([
  ["startJob", checks.isStartJobRequest],
  ["cancelJob", checks.isCancelJobRequest],
  ["reportJob", checks.isReportJobRequest],
  ["inspectRun", checks.isInspectRunRequest],
  ["endRun", checks.isEndRunRequest],
  ["command", checks.isCommandRequest],
  ["cancel", checks.isCancelRequest],
  ["confirmUnsent", checks.isConfirmedUnsentRequest],
  ["handoff", checks.isHandedOffRequest],
  ["reorder", checks.isReorderRequest],
  ["queue", checks.isQueueRequest],
  ["task", checks.isTaskRequest],
  ["setting", checks.isSettingRequest],
  ["register", checks.isRegister],
  ["resumeAsset", checks.isResumeAssetRequest],
  ["availability", checks.isAvailabilityRequest],
  ["report", checks.isReportRequest],
  ["health", checks.isHealthRequest],
  ["contact", checks.isContactRequest],
  ["backlog", checks.isBacklogRequest],
]);

export function invalidRequest(input) {
  const check = validators.get(input?.type);
  if (!check || check(input)) return "Invalid request";
  const error = check.errors[0];
  const path = error.instancePath.split("/").slice(1);
  let value = input;
  for (const field of path) value = value[field];
  const { additionalProperty, missingProperty } = error.params;
  const field = path.join(".") || input.type;
  if (additionalProperty && checks.isRequestId(additionalProperty))
    return `Unknown ${field} field ${additionalProperty}`;
  if (missingProperty) return `Missing ${field} field ${missingProperty}`;
  if (["enum", "const"].includes(error.keyword) && checks.isRequestId(value))
    return `Unknown ${field} value ${value}`;
  return `Invalid ${field}: ${error.message}`;
}
