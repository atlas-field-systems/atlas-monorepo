import type { JSONSchema7 as Schema } from "json-schema";
import type { Protocol } from "@atlas-field-systems/protocol";
import protocol from "@atlas-field-systems/protocol/protocol.json" with { type: "json" };

type Field = Schema | { optional: Schema };
const optional = (optional: Schema) => ({ optional });
function object(fields: Record<string, Field>): Schema {
  const required: string[] = [];
  const properties: Record<string, Schema> = {};
  for (const [key, field] of Object.entries(fields)) {
    if ("optional" in field) properties[key] = field.optional;
    else {
      required.push(key);
      properties[key] = field;
    }
  }
  return { type: "object", additionalProperties: false, required, properties };
}

const ref = (name: keyof Definitions | `${keyof Definitions}/${string}`): Schema => ({ $ref: "#/$defs/" + name });
function field(name: keyof Protocol | `${keyof Protocol}/${string}`): Schema {
  return { $ref: protocol.$id + "#/$defs/" + name };
}
function property<T extends keyof Protocol>(record: T, key: keyof Protocol[T] & string) {
  return field(`${record}/properties/${key}`);
}
const literal = (value: string | number | boolean): Schema => ({ const: value });
const list = (items: Schema): Schema => ({ type: "array", items });
const oneOf = (...oneOf: Schema[]): Schema => ({ oneOf });
const union = (...names: (keyof Definitions)[]) => oneOf(...names.map(ref));

function connect(kind: "interface" | "gateway" | "plugin", fields: Record<string, Field>, name = nonempty) {
  return object({ type: literal("connect"), version, kind: literal(kind), name, ...fields });
}
function message(type: string, fields: Record<string, Field> = {}) {
  return object({ type: literal(type), requestId, ...fields });
}
function decision(event: string | string[], actor: Schema, fields: Record<string, Field>) {
  const type = typeof event === "string" ? literal(event) : { enum: event };
  return object({ type, source: core, actor, decidedAt: instant, ...fields });
}
function received(type: string, source: Schema, fields: Record<string, Field>, receivedAt = instant) {
  return object({ type: literal(type), source, actor: gateway, receivedAt, ...fields });
}

const requestId = ref("RequestId");
const instant = ref("Instant");
const assetId = field("AssetId");
const pluginId = field("PluginId");
const taskId = field("TaskId");
const gatewayId = property("Gateway", "id");
const featureId = property("GeoFeature", "id");
const objectId = property("ObjectMetadata", "id");
const jobId = ref("JobId");
const managementId = ref("ManagementId");
const gateway = ref("GatewaySession");
const gatewaySessionId = ref("GatewaySession/properties/id");
const operator = ref("InterfaceSession");
const interfaceId = ref("InterfaceSession/properties/id");
const refusalReason = ref("Refused/properties/reason");
const reportId = ref("ReportRequest/properties/reportId");
const plugin = ref("PluginSession");
const contributor = ref("Contributor");
const timestamp = field("Timestamp");
const text = field("Text");
const core = literal("core");
const pluginJobTypes = property("Plugin", "pluginJobTypes");
const health = property("Gateway", "health");
const availableCommands = field("Availability");
const wantedQueue = property("Asset", "wantedQueue");
const attribution = field("Attribution");
const job = field("PluginJob");
const targets = ref("CancellationTargets");
const version = ref("Version");
const boolean: Schema = { type: "boolean" };
const count: Schema = { type: "integer", minimum: 0 };
const uuid: Schema = { type: "string", format: "uuid" };
const nonempty: Schema = { ...field("Text"), type: "string", minLength: 1 };
const pattern = /\S/.source;
const reason: Schema = { ...field("Text"), type: "string", pattern };
const attemptedValue: Schema = { anyOf: [{ type: ["boolean", "number", "null"] }, text] };

const interfaceSession = {
  kind: literal("interface"), id: nonempty, name: nonempty, role: ref("Role"), username: optional(requestId),
};
const credentials = { username: requestId, password: requestId };
const keyFields = {
  kind: { enum: ["gateway", "plugin"] }, label: { ...text, type: "string", minLength: 1, pattern },
} satisfies Record<string, Schema>;
const taskFields = { id: taskId, assetId, action: field("Command"), execution: field("Execution") };
const confirmation = { confirmedAt: optional(instant), confirmedBy: optional(oneOf(core, gatewaySessionId, assetId)) };
const refusedAction = {
  action: ref("AttemptedAction"), reason: refusalReason, decidedAt: instant, doItNow: optional(literal(true)),
};
const delivery = { receivedAt: instant, taskId, source: gatewaySessionId, actor: gateway, assetId };
const management = { source: oneOf(gatewayId, core), actor: ref("Session"), decidedAt: instant, gatewayId };
const sourceId = property("Observation", "sourceId");
const thread = property("Observation", "thread");
const region = ref("Region");
const observation = field("Observation");
const taskUpdate = field("TaskUpdate");
const queue = field("ConfirmedQueue");
const tiles = literal("openfreemap");
const terrain = literal("mapterhorn");
const apiKey = optional({ type: ["string", "null"], minLength: 1, maxLength: 4096 });
const providerInfo = (provider: Schema) => object({
  provider, maxZoom: { type: "integer" }, credits: { type: "array", minItems: 1, items: ref("MapCredit") },
});
const jobFields = {
  id: jobId, pluginId, type: property("PluginJob", "type"), target: field("PluginJobTarget"),
  options: property("PluginJob", "options"), execution: field("PluginJobExecution"),
  resultCount: property("PluginJob", "resultCount"), stale: boolean,
};
const answer = optional(property("PluginJob", "answer"));
const resultsSummary = {
  type: literal("jobResultsReplaced"), source: pluginId, actor: plugin, receivedAt: instant, job,
};
const featureFields = {
  label: { ...property("GeoFeature", "label"), type: "string", pattern },
  colour: property("GeoFeature", "colour"),
  geometry: property("GeoFeature", "geometry"),
  note: optional(property("GeoFeature", "note")),
} satisfies Record<string, Field>;
const fileFields = {
  name: property("ObjectMetadata", "name"), note: optional(property("ObjectMetadata", "note")),
  assetId: optional(assetId),
};

// Class fields let TypeScript check forward references against the same list of names.
class Definitions {
  AreaOutline = object({
    west: { type: "number", minimum: -180, maximum: 180 },
    east: { type: "number", minimum: -180, maximum: 180 },
    south: { type: "number", minimum: -85.0511287798066, maximum: 85.0511287798066 },
    north: { type: "number", minimum: -85.0511287798066, maximum: 85.0511287798066 },
  });
  OperatingArea = object({
    outline: ref("AreaOutline"),
    status: { enum: ["downloading", "ready", "failed"] },
    percent: { type: "integer", minimum: 0, maximum: 100 },
  });
  SelectAreaRequest = message("selectArea", { outline: ref("AreaOutline") });
  AreaSelected = decision("areaSelected", operator, { area: ref("OperatingArea") });
  AreaUpdate = decision(["areaProgress", "areaFailed"], core, { area: ref("OperatingArea") });
  GroundHeight = object({ height: { type: "number" } });
  MapCredit = object({ name: { type: "string", minLength: 1 }, url: { type: "string", minLength: 1 } });
  SetMapProviders = object({ requestId, selection: ref("MapSelection") });
  MapProvidersReply = oneOf(ref("Refused"), message("accepted", { providers: ref("MapProviders") }));
  ProvidersSelected = decision("providersSelected", operator, {
    tiles: ref("MapSelection/properties/tiles/properties/provider"),
    terrain: ref("MapSelection/properties/terrain/properties/provider"),
  });
  MapSelection = object({
    tiles: object({ provider: tiles, key: apiKey }), terrain: object({ provider: terrain, key: apiKey }),
  });
  MapProviders = object({
    tiles: object({ provider: tiles, keySet: boolean }), terrain: object({ provider: terrain, keySet: boolean }),
  });
  MapInfo = object({ tiles: providerInfo(tiles), terrain: providerInfo(terrain) });

  Version = literal(1);
  VersionMismatch = object({ type: literal("versionMismatch"), version: { type: "integer" } });
  GatewayConnect = connect("gateway", { previousRun: optional(instant), gatewayId: optional(gatewayId) });
  Connect = union("GatewayConnect", "InterfaceConnect", "TicketConnect", "KeyConnect", "PluginConnect");
  GatewaySession = object({ kind: literal("gateway"), id: gatewayId, name: nonempty });
  Session = union("GatewaySession", "InterfaceSession", "PluginSession");
  ConnectingGateway = object({
    id: gatewayId,
    name: nonempty,
    assetIds: property("Gateway", "assetIds"),
    contact: field("Contact"),
    health: optional(health),
  });
  AssetRecord = object({
    id: property("Asset", "id"),
    name: property("Asset", "name"),
    description: property("Asset", "description"),
    contact: property("Asset", "contact"),
    catchingUp: property("Asset", "catchingUp"),
    availability: property("Asset", "availability"),
    requestedSettings: property("Asset", "requestedSettings"),
    reports: property("Asset", "reports"),
    wantedQueue,
    queue: optional(property("Asset", "queue")),
    running: optional(property("Asset", "running")),
    routeOriginSince: optional(timestamp),
    staleWork: optional(object({ queues: literal(true), taskIds: wantedQueue })),
  });
  Records = object({
    gateways: list(ref("GatewayRecord")),
    assets: list(ref("AssetRecord")),
    tasks: optional(list(ref("TaskRecord"))),
    objects: optional(list(ref("ObjectRecord"))),
    area: optional(ref("OperatingArea")),
    features: optional(list(ref("FeatureRecord"))),
    observations: optional(list(ref("Sighting"))),
    plugins: optional(list(field("Plugin"))),
    pluginControls: optional(list(ref("PluginControl"))),
    jobs: optional(list(ref("JobRecord"))),
  });
  Snapshot = object({
    activityCount: optional(count),
    type: literal("snapshot"),
    version,
    mode: ref("RunMode"),
    run: timestamp,
    session: ref("Session"),
    records: ref("Records"),
    uploadToken: optional(uuid),
    historyToken: optional(uuid),
    lastThread: optional(count),
  });
  LateReport = oneOf(
    object({ assetId, receivedAt: timestamp, measurement: field("AssetReport") }),
    object({ assetId, measurement: observation, region, receivedAt: timestamp }),
    object({ pluginId, measurement: observation, region, receivedAt: instant }),
  );
  Update = object({
    activityCount: optional(count),
    type: literal("update"),
    lateReport: optional(ref("LateReport")),
    records: ref("Records"),
  });
  Declaration = object({ name: nonempty, description: field("Description"), availableCommands });
  Register = message("register", { asset: ref("Declaration") });
  AvailabilityRequest = message("availability", { assetId, availableCommands });
  Request = union(
    "SelectAreaRequest", "EndRunRequest", "InspectRunRequest", "AvailabilityRequest", "Register",
    "ReportRequest", "HealthRequest", "ContactRequest", "BacklogRequest", "CommandRequest",
    "SettingRequest", "ReorderRequest", "QueueRequest", "TaskRequest", "CancelRequest",
    "ConfirmedUnsentRequest", "HandedOffRequest", "AccountRequest", "DevicesRequest", "ServiceRequest",
    "DisconnectDeviceRequest", "KeyRequest", "GatewayDetailsRequest", "ManageGatewayRequest",
    "ManagementResultRequest", "ResumeAssetRequest", "ReplaceFileNoteRequest", "DeleteFileRequest",
    "CreateFeatureRequest", "ReplaceFeatureRequest", "DeleteFeatureRequest", "ObserveRequest",
    "SetPluginControlRequest", "StartJobRequest", "CancelJobRequest", "ReportJobRequest",
    "SaveJobResultRequest",
  );
  Registered = message("accepted", { assetId, lastThread: count });
  Refused = message("refused", { reason: nonempty });
  Reply = union(
    "RunInspected", "Registered", "Refused", "Reported", "TaskAccepted", "Devices", "ServiceReply",
    "KeyCreated", "KeyList", "ManagementAccepted", "ObjectAccepted", "FeatureAccepted", "JobAccepted",
  );
  ServerMessage = union("Snapshot", "Update", "Reply", "VersionMismatch", "Heartbeat", "Management");
  Started = object({
    type: literal("started"),
    area: optional(ref("OperatingArea")),
    source: core,
    actor: core,
    decidedAt: timestamp,
    mode: optional(ref("RunMode")),
  });
  Connected = object({
    type: literal("connected"),
    source: core,
    actor: ref("Session"),
    decidedAt: timestamp,
    pluginJobTypes: optional(pluginJobTypes),
  });
  AssetRegistered = object({
    type: literal("registered"),
    source: gatewayId,
    actor: gateway,
    decidedAt: timestamp,
    asset: field("Asset"),
  });
  AvailabilityReceived = received("availability", assetId, { availableCommands }, timestamp);
  Dispatched = object({
    type: literal("dispatched"),
    source: core,
    actor: core,
    gatewayId: gatewaySessionId,
    taskId,
    decidedAt: timestamp,
  });
  Entry = union(
    "ProvidersSelected", "AreaSelected", "AreaUpdate", "Ended", "AvailabilityReceived", "Dispatched",
    "Started", "Connected", "AssetRegistered", "Measured", "HealthReceived", "ContactReceived",
    "BacklogReceived", "Disconnected", "TaskRequested", "CommandRefused", "SettingRequested",
    "Reordered", "QueueReceived", "TaskReceived", "CancelRequested", "ConfirmedUnsent", "HandedOff",
    "GatewayDetailsReceived", "ManagementEvent", "Observed", "Refined", "FeatureEvent", "FileEvent",
    "PluginControlEvent", "JobResultsEntry", "JobEvent",
  );

  InterfaceConnect = connect("interface", { deviceId: nonempty });
  InterfaceSession = object(interfaceSession);
  PositionReport: Schema = { ...field("AssetReport"), type: "object", properties: { report: { const: "position" } } };
  ReportRequest = message("report", { assetId, reportId: nonempty, measurement: field("Report") });
  Reported = message("accepted");
  Measured = received("measured", assetId, { measurement: field("AssetReport") }, timestamp);
  RequestId = nonempty;
  Instant = timestamp;
  AssetState = object({
    run: instant,
    at: instant,
    asset: ref("AssetRecord"),
    tasks: optional(ref("Records/properties/tasks")),
  });
  TrailPoint = object({ measurement: ref("PositionReport"), receivedAt: timestamp });
  Trail = object({ run: timestamp, assetId, points: list(ref("TrailPoint")) });

  HealthRequest = message("health", { health });
  HealthReceived = received("health", gatewayId, { health });
  ContactRequest = message("contact", { assetId, status: { enum: ["yes", "no"] } });
  ContactReceived = received("contact", assetId, { status: { enum: ["yes", "no"] } });
  BacklogRequest = message("backlog", { assetId, gatewayPending: boolean, fieldlinkPending: boolean });
  BacklogReceived = received("backlog", assetId, { gatewayPending: boolean, fieldlinkPending: boolean });
  Disconnected = object({
    type: literal("disconnected"),
    source: core,
    actor: oneOf(core, operator),
    session: ref("Session"),
    decidedAt: instant,
  });
  Heartbeat = object({ type: literal("heartbeat") });

  CommandRequest = message("command", { assetId, action: field("Command"), doItNow: optional(literal(true)) });
  TaskAccepted = message("accepted", { taskId });
  TaskRequested = decision("taskRequested", contributor, { task: field("Task"), targets: optional(targets) });
  OperationalTask = object({
    ...taskFields, createdAt: instant, cancellation: optional(object({ requestedAt: instant, ...confirmation })),
  });
  TaskRecord = union("AttributedTask", "OperationalTask");
  AttemptedAction = object({
    command: text, altitude: optional(attemptedValue),
    position: optional(object({
      latitude: optional(attemptedValue), longitude: optional(attemptedValue), altitude: optional(attemptedValue),
    })),
  });
  CommandRefused = object({ type: literal("commandRefused"), source: core, actor: ref("Session"), assetId, ...refusedAction });
  WorkDecision = oneOf(
    object({ type: literal("accepted"), task: ref("TaskRecord"), decidedAt: instant, targets: optional(targets) }),
    object({ type: literal("refused"), ...refusedAction, requestedBy: optional(requestId) }),
    object({ type: literal("reordered"), decidedAt: instant, wantedQueue, requestedBy: optional(interfaceId) }),
    object({ type: literal("queue"), gatewayId: gatewaySessionId, receivedAt: instant, queue }),
    object({ type: literal("task"), gatewayId: gatewaySessionId, receivedAt: instant, update: taskUpdate }),
    object({ type: literal("cancelRequested"), decidedAt: instant, targets, requestedBy: optional(interfaceId) }),
    object({ type: literal("confirmedUnsent"), receivedAt: instant, taskId, gatewayId: gatewaySessionId }),
    object({ type: literal("handedOff"), receivedAt: instant, taskId, gatewayId: gatewaySessionId }),
  );
  WorkHistory = object({ run: instant, assetId, decisions: list(ref("WorkDecision")) });
  TargetAsset = assetId;
  SettingRequest = message("setting", { assetId, setting: field("AssetSetting") });
  SettingRequested = decision("settingRequested", contributor, { assetId, setting: field("AssetSetting") });
  ReorderRequest = message("reorder", { assetId, wantedQueue });
  Reordered = object({
    type: literal("reordered"),
    source: core,
    actor: contributor,
    assetId,
    decidedAt: instant,
    wantedQueue,
  });
  QueueRequest = message("queue", { assetId, reportId, queue });
  QueueReceived = received("queue", assetId, { queue });
  TaskRequest = message("task", { assetId, reportId, update: taskUpdate });
  TaskReceived = received("task", assetId, { update: taskUpdate });
  CancelRequest = message("cancel", { taskId });
  CancellationTargets = list(object({ taskId, confirmedBy: optional(core) }));
  CancelRequested = object({
    type: literal("cancelRequested"),
    decidedAt: instant,
    targets,
    source: core,
    actor: contributor,
    assetId,
  });
  AttributedTask = object({
    ...taskFields, attribution,
    cancellation: optional(object({ requestedAt: instant, requestedBy: interfaceId, ...confirmation })),
  });
  ConfirmedUnsentRequest = message("confirmUnsent", { assetId, taskId });
  ConfirmedUnsent = object({ type: literal("confirmedUnsent"), ...delivery });
  HandedOffRequest = message("handoff", { assetId, taskId });
  HandedOff = object({ type: literal("handedOff"), ...delivery });

  InspectRunRequest = message("inspectRun");
  RunInspection = object({
    run: instant,
    warning: literal("Ending a Run cannot stop physical motion."),
    unfinished: list(ref("AttributedTask")),
    unfinishedJobs: optional(list(ref("AttributedJob"))),
  });
  RunInspected = message("accepted", { inspection: ref("RunInspection") });
  EndRunRequest = message("endRun", { run: instant });
  Ended = decision("ended", oneOf(operator, literal("local")), { stop: boolean });
  RunMode: Schema = { enum: ["open", "normal"] };
  Role: Schema = { enum: ["observer", "operator", "admin"] };
  Login = object(credentials);
  SignedIn = object({ token: uuid });
  LiveTicket = object({ ticket: uuid });
  TicketConnect = connect("interface", { ticket: uuid }, requestId);
  CreateAccountRequest = message("createAccount", { ...credentials, role: ref("Role") });
  ResetPasswordRequest = message("resetPassword", credentials);
  ChangeRoleRequest = message("changeRole", { username: requestId, role: ref("Role") });
  DeleteAccountRequest = message("deleteAccount", { username: requestId });
  ChangePasswordRequest = message("changePassword", { password: requestId });
  AccountRequest = union(
    "CreateAccountRequest", "ResetPasswordRequest", "ChangeRoleRequest", "DeleteAccountRequest",
    "ChangePasswordRequest",
  );
  Device = object({ ...interfaceSession, contact: field("Contact") });
  Devices = message("accepted", { devices: list(ref("Device")) });
  DevicesRequest = message("devices");
  DisconnectDeviceRequest = message("disconnectDevice", { deviceId: requestId });
  ProgramKey: Schema = { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" };

  KeyMetadata = object({ id: requestId, ...keyFields, createdAt: instant });
  CreateKeyRequest = message("createKey", keyFields);
  ListKeysRequest = message("listKeys");
  RevokeKeyRequest = message("revokeKey", { keyId: requestId });
  KeyRequest = union("CreateKeyRequest", "ListKeysRequest", "RevokeKeyRequest");
  KeyCreated = message("accepted", { key: ref("ProgramKey"), metadata: ref("KeyMetadata") });
  KeyList = message("accepted", { keys: list(ref("KeyMetadata")) });
  KeyConnect = union("PluginKeyConnect", "GatewayKeyConnect");

  ActivityEvent = oneOf(
    ref("ProvidersSelected"), ref("AreaSelected"), ref("AvailabilityReceived"), ref("Started"),
    ref("Connected"), ref("AssetRegistered"),
    {
      type: "object",
      properties: { measurement: { type: "object", properties: { report: literal("setting") } } },
      ...ref("Measured"),
    },
    ref("HealthReceived"), ref("ContactReceived"), ref("BacklogReceived"), ref("Disconnected"),
    ref("TaskRequested"), ref("CommandRefused"), ref("SettingRequested"), ref("Reordered"),
    ref("QueueReceived"), ref("TaskReceived"), ref("CancelRequested"), ref("ConfirmedUnsent"),
    ref("HandedOff"), ref("ManagementEvent"), ref("ManagementSummary"), ref("FeatureEvent"),
    ref("FileEvent"), ref("PluginControlEvent"), ref("JobResultsSummary"), ref("JobEvent"),
  );
  Activity = object({ run: instant, events: list(ref("ActivityEvent")) });
  ServiceRequest = message("service");
  ServiceReply = message("accepted", { status: ref("ServiceStatus") });
  ServiceStatus = object({
    health: { enum: ["ok", "storageFull"] },
    uptimeMs: count,
    runDurationMs: count,
    connected: object({ interfaces: count, gateways: count, assets: count, plugins: count }),
    load: { type: "number", minimum: 0, maximum: 1 },
    usedBytes: count,
    totalBytes: count,
  });

  GatewayRecord = oneOf(ref("ConnectingGateway"), field("Gateway"), field("GatewayAdmin"));
  GatewayDetails = object({
    health,
    fieldlink: property("GatewayAdmin", "fieldlink"),
    settings: property("GatewayAdmin", "settings"),
  });
  GatewayDetailsRequest = message("gatewayDetails", { details: ref("GatewayDetails") });
  GatewayDetailsReceived = received("gatewayDetails", gatewayId, { details: ref("GatewayDetails") });
  ManagementId = uuid;
  ManagementAction = oneOf(
    object({
      type: literal("edit"),
      target: { enum: ["gateway", "fieldlink"] },
      setting: text,
      value: field("Value"),
    }),
    object({ type: literal("restart"), target: { enum: ["gateway", "fieldlink"] } }),
  );
  ManageGatewayRequest = message("manageGateway", { gatewayId, action: ref("ManagementAction") });
  ManagementAccepted = message("accepted", { managementId });
  Management = object({ type: literal("management"), managementId, action: ref("ManagementAction") });
  ManagementResult = oneOf(
    object({ status: literal("succeeded"), value: field("Value") }),
    object({ status: literal("succeeded") }),
    object({ status: literal("failed"), reason }),
  );
  ManagementResultRequest = message("managementResult", { managementId, outcome: ref("ManagementResult") });
  ManagementEvent = object({
    type: literal("management"),
    ...management,
    managementId,
    action: ref("ManagementAction"),
    outcome: oneOf(
      ref("ManagementResult"),
      object({ status: literal("relayed") }),
      object({ status: { enum: ["refused", "unknown"] }, reason }),
    ),
  });
  ManagementSummary = object({
    type: literal("managementSummary"),
    ...management,
    operation: { enum: ["edit", "restart"] },
    target: { enum: ["gateway", "fieldlink"] },
    status: { enum: ["relayed", "refused", "failed", "succeeded", "unknown"] },
  });
  ResumeAssetRequest = message("resumeAsset", { assetId });

  Region = object({
    outline: field("Polygon"),
    height: oneOf(literal("ground"), object({ minimum: { type: "number" }, maximum: { type: "number" } })),
  });
  Sighting = object({ measurement: observation, region, receivedAt: timestamp });
  Observed = object({
    type: literal("observed"),
    source: sourceId,
    actor: union("GatewaySession", "PluginSession"),
    measurement: observation,
    region,
    receivedAt: timestamp,
  });
  Refined = object({
    type: literal("refined"),
    source: core,
    actor: core,
    sourceId,
    thread,
    observedAt: timestamp,
    region,
    decidedAt: timestamp,
  });
  SightingHistory = object({
    run: timestamp,
    sourceId,
    thread,
    sightings: list(ref("Sighting")),
  });

  FeatureInput = object(featureFields);
  CreateFeatureRequest = message("createFeature", { feature: ref("FeatureInput") });
  FeatureAccepted = message("accepted", { featureId });
  ReplaceFeatureRequest = message("replaceFeature", { featureId, feature: ref("FeatureInput") });
  DeleteFeatureRequest = message("deleteFeature", { featureId });
  DeletedFeature = object({ id: featureId, attribution, deletedAt: instant });
  FeatureRecord = union("AttributedFeature", "OperationalFeature");
  AttributedFeature = oneOf(field("GeoFeature"), ref("DeletedFeature"));
  FeatureEvent = oneOf(
    decision(["featureCreated", "featureReplaced"], contributor, { feature: field("GeoFeature") }),
    decision("featureDeleted", contributor, { feature: ref("DeletedFeature") }),
  );
  OperationalFeature = oneOf(
    object({ id: featureId, createdAt: instant, ...featureFields }),
    object({ id: featureId, createdAt: instant, deletedAt: instant }),
  );
  OperationalFeatureEvent = object({
    type: { enum: ["featureCreated", "featureReplaced", "featureDeleted"] },
    decidedAt: instant,
    feature: ref("OperationalFeature"),
  });
  FeatureHistory = object({
    run: instant,
    featureId,
    events: { type: "array", minItems: 1, items: union("FeatureEvent", "OperationalFeatureEvent") },
  });

  Upload = object({ requestId, ...fileFields });
  ObjectAccepted = message("accepted", { objectId });
  UploadReply = union("ObjectAccepted", "Refused");
  ReplaceFileNoteRequest = message("replaceFileNote", {
    objectId,
    note: optional(property("ObjectMetadata", "note")),
  });
  DeleteFileRequest = message("deleteFile", { objectId });
  DeletedObject = object({ id: objectId, attribution, deletedAt: instant });
  OperationalObject = oneOf(
    object({ id: objectId, createdAt: instant, ...fileFields }),
    object({ id: objectId, createdAt: instant, deletedAt: instant, assetId: optional(assetId) }),
  );
  ObjectRecord = oneOf(field("ObjectMetadata"), ref("DeletedObject"), ref("OperationalObject"));
  FileEvent = oneOf(
    decision(["fileUploaded", "fileNoteReplaced"], contributor, { object: field("ObjectMetadata") }),
    object({
      type: literal("fileUploaded"),
      source: assetId,
      actor: gateway,
      decidedAt: instant,
      object: field("ObjectMetadata"),
    }),
    decision("fileDeleted", contributor, { object: ref("DeletedObject") }),
  );
  ObjectId = objectId;

  PluginConnect = connect("plugin", { installationId: nonempty, pluginJobTypes: optional(pluginJobTypes) });
  PluginSession = object({ kind: literal("plugin"), id: pluginId, name: nonempty });
  ObserveRequest = message("observe", {
    reportId,
    measurement: observation,
  });
  Contributor = union("InterfaceSession", "PluginSession");
  PluginControl = object({ pluginId, mayCommandAssets: boolean });
  SetPluginControlRequest = message("setPluginControl", { pluginId, mayCommandAssets: boolean });
  PluginControlEvent = decision("pluginControl", operator, {
    pluginId,
    mayCommandAssets: boolean,
  });
  PluginKeyConnect = connect("plugin", { key: ref("ProgramKey"), pluginJobTypes: optional(pluginJobTypes) });
  GatewayKeyConnect = connect("gateway", { key: ref("ProgramKey") });

  JobId = property("PluginJob", "id");
  StartJobRequest = message("startJob", {
    pluginId,
    jobType: property("PluginJob", "type"),
    target: field("PluginJobTarget"),
    options: property("PluginJob", "options"),
  });
  JobAccepted = message("accepted", { jobId });
  JobEvent = oneOf(
    decision(["jobStarted", "jobCancelRequested"], contributor, { job }),
    object({ type: literal("jobReported"), source: pluginId, actor: plugin, receivedAt: instant, job }),
  );
  AttributedJob = object({ ...jobFields, attribution, answer });
  OperationalJob = object({ ...jobFields, createdAt: instant, answer });
  JobRecord = union("AttributedJob", "OperationalJob");
  CancelJobRequest = message("cancelJob", { jobId });
  ReportJobRequest = oneOf(
    message("reportJob", {
      jobId,
      eventTime: instant,
      state: { enum: ["running", "done", "cancelled"] },
      answer,
      reason: optional(text),
    }),
    message("reportJob", {
      jobId,
      eventTime: instant,
      state: literal("failed"),
      answer,
      reason: field("PluginJobExecution/oneOf/1/properties/reason"),
    }),
  );
  SaveJobResultRequest = message("saveJobResult", { jobId, result: field("WorkingResult") });
  WorkingResults = list(field("WorkingResult"));
  JobResults = object({ run: instant, jobId, results: ref("WorkingResults") });
  ReplaceJobResults = object({ requestId, results: ref("WorkingResults") });
  JobResultsReply = union("JobAccepted", "Refused");
  JobResultsEntry = object({ ...resultsSummary, results: ref("WorkingResults") });
  JobResultsSummary = object(resultsSummary);
}

const definitions: Record<keyof Definitions, Schema> = new Definitions();
export default {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://atlas-field-systems.github.io/api/api.json",
  $defs: definitions,
} satisfies Schema;
