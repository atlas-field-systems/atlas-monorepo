import {
  isCommand,
  isObservation,
  isTaskUpdate,
  type Position,
  type Gateway,
  type Task,
  type PluginJob,
  type Observation,
} from "@atlas-field-systems/protocol";

declare const value: unknown;
if (isCommand(value) && value.command === "move-to") {
  const target: Position = value.position;
}
if (isTaskUpdate(value) && value.state === "failed") {
  const reason: string = value.reason;
}
if (isObservation(value)) {
  const sighting: Observation = value;
  // @ts-expect-error Only Assets can supply a SIDC.
  sighting.classification.sidc;
}
declare const gateway: Gateway;
// @ts-expect-error Operational Gateway views exclude management settings.
gateway.fieldlink.settings;
const queued: Task["execution"]["state"] = "queued";
// @ts-expect-error Plugin Jobs never queue.
const invalid: PluginJob["execution"]["state"] = queued;
