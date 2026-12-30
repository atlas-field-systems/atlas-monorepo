import {
  version,
  isActivity,
  isGroundHeight,
  isMapInfo,
  isMapProviders,
  isSetMapProviders,
  isMapProvidersReply,
  isObjectId,
  isUpload,
  isUploadReply,
  isJobId,
  isJobResults,
  isJobResultsReply,
  isReplaceJobResults,
  isFeatureHistory,
  isTrail,
  isSightingHistory,
  isLogin,
  isSignedIn,
  isLiveTicket,
  isWorkHistory,
  isOperationalTask,
  isAssetState,
  isInstant,
  isConnect,
  isRequest,
  isRequestId,
  isRunInspected,
  isManagementAccepted,
  isDevices,
  isServiceReply,
  isKeyCreated,
  isKeyList,
  invalidRequest,
  isServerMessage,
  type Api,
  type AssetRecord as Asset,
  type GatewayRecord,
  type Records,
  type Reply,
} from "@atlas-field-systems/api";

export class ValidationError extends Error {}
export class TransportError extends Error {
  constructor(
    message: string,
    readonly outcome?: "unknown" | "unsent",
    readonly requestId?: string,
  ) {
    super(message);
  }
}
class ProgramBusy extends TransportError {}
export class VersionError extends Error {
  readonly clientVersion = version;
  readonly update: "core" | Api["Connect"]["kind"];
  constructor(
    readonly coreVersion: number,
    kind: Api["Connect"]["kind"],
  ) {
    const update = coreVersion < version ? "core" : kind;
    const component = {
      plugin: "the client (Plugin)",
      core: "Core",
      interface: "Interface",
      gateway: "the client (Gateway)",
    };
    super(`Core API ${coreVersion}, client API ${version}. Update ${component[update]}.`);
    this.update = update;
  }
}

export class AuthenticationError extends Error {}
function endpoint(url: string, path: string) {
  const target = new URL(path, url);
  if (target.protocol !== "https:") throw new ValidationError("HTTPS required");
  return target;
}
async function fetchCore(url: URL, options: RequestInit) {
  try {
    return await fetch(url, options);
  } catch {
    throw new TransportError("Connection failed.");
  }
}
async function post(url: string, path: string, token?: string, body?: Api["Login"]) {
  const response = await fetchCore(endpoint(url, path), {
    method: "POST",
    redirect: "error",
    headers: token ? { Authorization: "Bearer " + token } : { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (response.status === 401) throw new AuthenticationError("Sign in required");
  if (!response.ok) throw new TransportError("HTTP " + response.status);
  return response;
}
function sessionKey(url: string) {
  return "atlas:" + endpoint(url, "/").origin;
}
function savedSession(url: string) {
  return globalThis.window?.sessionStorage.getItem(sessionKey(url)) ?? undefined;
}
function forget(url: string, token: string) {
  if (savedSession(url) === token) window.sessionStorage.removeItem(sessionKey(url));
}
export async function login(url: string, username: string, password: string) {
  const input = { username, password };
  if (!isLogin(input)) throw new ValidationError("Invalid credentials");
  const result: unknown = await (await post(url, "/login", undefined, input)).json();
  if (!isSignedIn(result)) throw new ValidationError("Invalid login reply");
  globalThis.window?.sessionStorage.setItem(sessionKey(url), result.token);
  return result.token;
}
export async function logout(url: string, token = savedSession(url)) {
  if (!token) throw new AuthenticationError("Sign in required");
  await post(url, "/logout", token);
  forget(url, token);
}
type ConnectOptions = { onVersionMismatch?: (error: VersionError) => void; signal?: AbortSignal };
export async function resume(
  url: string,
  name: string,
  token = savedSession(url),
  options?: ConnectOptions,
) {
  if (!token) throw new AuthenticationError("Sign in required");
  return connect(url, { kind: "interface", name, token }, options);
}

export type ActivityRange = { run: string; after: number; through: number };
export type Outage = ActivityRange & { count: number; durationMs: number };
export type Status = "live" | "stale" | "closed";
type Identity =
  | Omit<Api["InterfaceConnect"], "version" | "type">
  | Omit<Api["GatewayKeyConnect"], "version" | "type">
  | Omit<Api["PluginKeyConnect"], "version" | "type">
  | Omit<Api["PluginConnect"], "version" | "type">
  | Omit<Api["GatewayConnect"], "version" | "type">
  | { kind: "interface"; name: string; token: string };
export async function connect(url: string, identity: Identity, options: ConnectOptions = {}) {
  for (;;) {
    options.signal?.throwIfAborted();
    try {
      return await open(url, identity, options.signal, options.onVersionMismatch);
    } catch (error) {
      if (error instanceof VersionError && identity.kind === "interface")
        options.onVersionMismatch?.(error);
      else if (!(
        error instanceof ProgramBusy &&
        (identity.kind === "plugin" ||
          (identity.kind === "gateway" && ("key" in identity || identity.gatewayId)))
      ))
        throw error;
      options.signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          reject(options.signal?.reason);
        };
        const timer = setTimeout(() => {
          options.signal?.removeEventListener("abort", stop);
          resolve();
        }, 1000);
        options.signal?.addEventListener("abort", stop, { once: true });
      });
    }
  }
}

function watches<T>() {
  const listeners = new Map<string, Set<(value: T) => void>>();
  return {
    watch(id: string, callback: (value: T) => void) {
      const callbacks = listeners.get(id) ?? new Set();
      listeners.set(id, callbacks);
      callbacks.add(callback);
      return () => {
        if (callbacks.delete(callback) && !callbacks.size) listeners.delete(id);
      };
    },
    notify(id: string, value: T) {
      for (const callback of listeners.get(id) ?? []) callback(value);
    },
  };
}

async function open(
  url: string,
  identity: Identity,
  signal?: AbortSignal,
  onMismatch?: (error: VersionError) => void,
) {
  const token = "token" in identity ? identity.token : undefined;
  const hello =
    "token" in identity
      ? { kind: identity.kind, name: identity.name, type: "connect", version }
      : { ...identity, type: "connect", version };
  if (token ? !isRequestId(identity.name) : !isConnect(hello))
    throw new ValidationError("Invalid identification");
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:") throw new ValidationError("HTTPS required");
  endpoint.protocol = "wss:";
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout>;
  let end: () => void;
  let status: Status = "stale";
  const listeners = new Set<(status: Status) => void>();
  function change(next: Status) {
    status = next;
    for (const listener of listeners) listener(next);
  }
  function allowedFeature(feature: Api["FeatureRecord"]) {
    return "attribution" in feature === (identity.kind !== "gateway");
  }
  function allowedTask(task: Api["TaskRecord"]) {
    return identity.kind === "gateway" ? isOperationalTask(task) : "attribution" in task;
  }
  const observationsChanged = watches<Api["Sighting"]>();
  const observations = new Map<string, Api["Sighting"]>();
  const objects = new Map<string, Api["ObjectRecord"]>();
  const objectsChanged = watches<Api["ObjectRecord"]>();
  let area: Api["OperatingArea"] | undefined;
  const areaChanged = watches<Api["OperatingArea"]>();
  const features = new Map<string, Api["FeatureRecord"]>();
  const featuresChanged = watches<Api["FeatureRecord"]>();
  const tasks = new Map<string, Api["TaskRecord"]>();
  const tasksChanged = watches<Api["TaskRecord"]>();
  const assets = new Map<string, Asset>();
  type Plugin = NonNullable<Records["plugins"]>[number];
  const controls = new Map<string, Api["PluginControl"]>();
  const controlsChanged = watches<Api["PluginControl"]>();
  const jobs = new Map<string, Api["JobRecord"]>();
  const assignedJobs = new Set<(job: Api["AttributedJob"]) => void>();
  const jobsChanged = watches<Api["JobRecord"]>();
  const plugins = new Map<string, Plugin>();
  const pluginsChanged = watches<Plugin>();
  const gateways = new Map<string, GatewayRecord>();
  const pictureChanged = new Set<() => void>();
  const assetsChanged = watches<Asset>();
  const gatewaysChanged = watches<GatewayRecord>();
  const management = new Set<(message: Api["Management"]) => void>();
  const lateReports = watches<Api["LateReport"]>();
  function outstandingCancellations(assetId: string) {
    return [...tasks.values()]
      .filter((task) => task.assetId === assetId && task.execution.cancelRequested)
      .map((task) => task.id);
  }
  function apply(records: Records) {
    if (records.area) area = records.area;
    for (const sighting of records.observations ?? []) {
      const { sourceId, thread } = sighting.measurement;
      observations.set(sourceId + "." + thread, sighting);
    }
    for (const file of records.objects ?? []) objects.set(file.id, file);
    for (const feature of records.features ?? []) features.set(feature.id, feature);
    for (const task of records.tasks ?? []) tasks.set(task.id, task);
    for (const asset of records.assets) assets.set(asset.id, asset);
    for (const control of records.pluginControls ?? []) controls.set(control.pluginId, control);
    for (const job of records.jobs ?? []) jobs.set(job.id, job);
    for (const plugin of records.plugins ?? []) plugins.set(plugin.id, plugin);
    for (const gateway of records.gateways) gateways.set(gateway.id, gateway);
    if (records.area) areaChanged.notify("area", records.area);
    for (const sighting of records.observations ?? []) {
      const { sourceId, thread } = sighting.measurement;
      observationsChanged.notify(sourceId + "." + thread, sighting);
    }
    for (const file of records.objects ?? []) objectsChanged.notify(file.id, file);
    for (const feature of records.features ?? []) featuresChanged.notify(feature.id, feature);
    for (const task of records.tasks ?? []) tasksChanged.notify(task.id, task);
    for (const control of records.pluginControls ?? [])
      controlsChanged.notify(control.pluginId, control);
    for (const job of records.jobs ?? []) {
      jobsChanged.notify(job.id, job);
      if (
        snapshot.session.kind === "plugin" &&
        job.pluginId === snapshot.session.id &&
        "attribution" in job
      )
        for (const listener of assignedJobs) listener(job);
    }
    for (const plugin of records.plugins ?? []) pluginsChanged.notify(plugin.id, plugin);
    for (const gateway of records.gateways) gatewaysChanged.notify(gateway.id, gateway);
    for (const asset of records.assets) assetsChanged.notify(asset.id, asset);
    for (const listener of pictureChanged) listener();
  }
  const writes = new Set<() => void>();
  const pending = new Map<
    string,
    { resolve: (reply: Reply) => void; reject: (error: Error) => void }
  >();
  function request(input: Api["Request"]): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (!isRequest(input)) throw new ValidationError(invalidRequest(input));
      if (pending.has(input.requestId)) throw new ValidationError("Duplicate request ID");
      if (status !== "live" || socket.readyState !== WebSocket.OPEN)
        throw new TransportError("Disconnected", "unsent", input.requestId);
      pending.set(input.requestId, { resolve, reject });
      socket.send(JSON.stringify(input));
    });
  }
  let snapshot: Api["Snapshot"];
  let lostAt: number;
  let activityCount: number | undefined;
  let outage: Outage | undefined;
  await new Promise<void>((resolve, reject) => {
    function attempt() {
      const peer = new WebSocket(endpoint);
      socket = peer;
      let initialized = false;
      let ended = false;
      let silence: ReturnType<typeof setTimeout>;
      const stop = () => fail(signal?.reason);
      if (!snapshot) signal?.addEventListener("abort", stop, { once: true });
      function reset() {
        clearTimeout(silence);
        silence = setTimeout(() => fail(new TransportError("Heartbeat lost.")), 5000);
      }
      function fail(error: Error, terminal = false) {
        if (ended) return;
        ended = true;
        clearTimeout(silence);
        signal?.removeEventListener("abort", stop);
        peer.close();
        for (const [id, call] of pending)
          call.reject(
            new TransportError(`${error.message} Request outcome unknown.`, "unknown", id),
          );
        pending.clear();
        for (const interrupt of writes) interrupt();
        if (!snapshot) return reject(error);
        if (status === "closed") return;
        if (terminal || error instanceof ValidationError) return change("closed");
        retry = setTimeout(attempt, 1000);
        if (status === "live") {
          lostAt = performance.now();
          change("stale");
        }
      }
      end = () => fail(new TransportError("Closed."), true);
      reset();
      peer.onopen = async () => {
        if (token) {
          try {
            const result: unknown = await (await post(url, "/ticket", token)).json();
            const identification = { ...hello, ...(isLiveTicket(result) ? result : {}) };
            if (!isConnect(identification))
              return fail(new ValidationError("Invalid live ticket or identification"));
            if (!ended) peer.send(JSON.stringify(identification));
          } catch (error) {
            if (error instanceof AuthenticationError) forget(url, token);
            fail(
              error instanceof Error ? error : new TransportError("Ticket failed"),
              error instanceof AuthenticationError,
            );
          }
          return;
        }
        if (ended) return;
        const gatewayId =
          !("key" in identity) && snapshot?.session.kind === "gateway"
            ? snapshot.session.id
            : undefined;
        peer.send(
          JSON.stringify(gatewayId ? { ...hello, gatewayId, previousRun: snapshot.run } : hello),
        );
      };
      peer.onclose = (event) => {
        if (!initialized && identity.kind === "plugin" && event.code === 1008)
          return fail(new ValidationError(event.reason || "Invalid Plugin registration"));
        if (token && event.code === 4001) forget(url, token);
        fail(
          event.code === 4001
            ? new AuthenticationError(
                identity.kind === "interface"
                  ? event.reason || "Sign in required"
                  : identity.kind === "plugin"
                    ? "Invalid Plugin key"
                    : "Invalid Gateway key",
              )
            : event.code === 4009
              ? new ProgramBusy(event.reason)
              : new TransportError(event.reason || "Connection lost."),
          event.code === 4004 || event.code === 4001,
        );
      };
      peer.onerror = () => fail(new TransportError("Connection failed."));
      peer.onmessage = (event) => {
        if (ended) return;
        let message: unknown;
        try {
          message = JSON.parse(event.data);
        } catch {
          return fail(new ValidationError("Invalid JSON"));
        }
        if (!isServerMessage(message)) return fail(new ValidationError("Invalid response"));
        if (!initialized && message.type !== "snapshot" && message.type !== "versionMismatch")
          return fail(new ValidationError("Expected initial snapshot"));
        if (
          message.type === "snapshot" &&
          (message.session.kind !== identity.kind ||
            (identity.kind === "gateway" && message.historyToken))
        )
          return fail(new ValidationError("Unexpected session"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          identity.kind !== "interface" &&
          message.activityCount !== undefined
        )
          return fail(new ValidationError("Unexpected activity"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.pluginControls?.some((control) => {
            const session = message.type === "snapshot" ? message.session : snapshot.session;
            return session.kind === "plugin"
              ? session.id !== control.pluginId
              : session.kind !== "interface" || session.role !== "admin";
          })
        )
          return fail(new ValidationError("Unexpected Plugin permission"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.gateways.some((g) => {
            const session = message.type === "snapshot" ? message.session : snapshot.session;
            return (
              "fieldlink" in g &&
              "settings" in g !== (session.kind === "interface" && session.role === "admin")
            );
          })
        )
          return fail(new ValidationError("Unexpected Gateway view"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.tasks?.some((task) => !allowedTask(task))
        )
          return fail(new ValidationError("Unexpected Task view"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.objects?.some(
            (file) => "attribution" in file !== (identity.kind !== "gateway"),
          )
        )
          return fail(new ValidationError("Unexpected Object view"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.features?.some((feature) => !allowedFeature(feature))
        )
          return fail(new ValidationError("Unexpected feature view"));
        if (
          (message.type === "snapshot" || message.type === "update") &&
          message.records.jobs?.some(
            (job) => "attribution" in job !== (identity.kind !== "gateway"),
          )
        )
          return fail(new ValidationError("Unexpected Job view"));
        if (
          (isKeyCreated(message) || isKeyList(message)) &&
          (snapshot.session.kind !== "interface" ||
            snapshot.session.role !== "admin" ||
            snapshot.mode !== "normal")
        )
          return fail(new ValidationError("Unexpected program key reply"));
        if (
          isManagementAccepted(message) &&
          (snapshot.session.kind !== "interface" || snapshot.session.role !== "admin")
        )
          return fail(new ValidationError("Unexpected management acceptance"));
        if (isServiceReply(message) && identity.kind !== "interface")
          return fail(new ValidationError("Unexpected service status"));
        if (
          isDevices(message) &&
          (snapshot.session.kind !== "interface" || snapshot.session.role === "observer")
        )
          return fail(new ValidationError("Unexpected device list"));
        if (
          isRunInspected(message) &&
          (snapshot.session.kind !== "interface" ||
            snapshot.session.role !== "admin" ||
            message.inspection.run !== snapshot.run)
        )
          return fail(new ValidationError("Unexpected Run inspection"));
        switch (message.type) {
          case "management":
            if (identity.kind !== "gateway")
              return fail(new ValidationError("Unexpected management"));
            for (const listener of management) listener(message);
            return;
          case "heartbeat":
            reset();
            peer.send(JSON.stringify({ type: "heartbeat" }));
            return;
          case "versionMismatch": {
            const error = new VersionError(message.version, identity.kind);
            if (snapshot) onMismatch?.(error);
            return fail(error, identity.kind !== "interface");
          }
          case "snapshot":
            if (initialized) return fail(new ValidationError("Duplicate snapshot"));
            initialized = true;
            signal?.removeEventListener("abort", stop);
            reset();
            outage = undefined;
            if (
              snapshot?.run === message.run &&
              activityCount !== undefined &&
              message.activityCount !== undefined
            ) {
              outage = {
                run: message.run,
                after: activityCount,
                through: message.activityCount,
                count: message.activityCount - activityCount,
                durationMs: Math.round(performance.now() - lostAt),
              };
            }
            activityCount = message.activityCount;
            snapshot = message;
            observations.clear();
            objects.clear();
            area = undefined;
            features.clear();
            tasks.clear();
            assets.clear();
            gateways.clear();
            plugins.clear();
            jobs.clear();
            controls.clear();
            status = "live";
            apply(message.records);
            if (status === "live") change("live");
            return resolve();
          case "update":
            activityCount = message.activityCount;
            apply(message.records);
            if (message.lateReport)
              lateReports.notify(
                "pluginId" in message.lateReport
                  ? message.lateReport.pluginId
                  : message.lateReport.assetId,
                message.lateReport,
              );
            return;
          default:
            pending.get(message.requestId)?.resolve(message);
            pending.delete(message.requestId);
        }
      };
    }
    attempt();
  });
  async function history(assetId: string, resource: string): Promise<unknown> {
    return readRun("assets/" + encodeURIComponent(assetId) + "/" + resource, resource !== "trail");
  }
  async function postRun(
    resource: string,
    requestId: string,
    body: FormData | string,
  ): Promise<unknown> {
    if (status !== "live" || !snapshot.uploadToken)
      throw new TransportError("Disconnected", "unsent", requestId);
    const headers = new Headers({ Authorization: "Bearer " + snapshot.uploadToken });
    if (typeof body === "string") headers.set("Content-Type", "application/json");
    const controller = new AbortController();
    const interrupted = new TransportError("Write interrupted", "unknown", requestId);
    let interrupt: () => void;
    const lost = new Promise<never>((_, reject) => {
      interrupt = () => {
        reject(interrupted);
        controller.abort();
      };
      writes.add(interrupt);
    });
    async function send() {
      const response = await fetch(new URL("/runs/" + snapshot.run + "/" + resource, url), {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      }).catch(() => {
        throw interrupted;
      });
      if (!response.ok)
        throw new TransportError("Write HTTP " + response.status, "unknown", requestId);
      return response.json().catch((error) => {
        if (error instanceof SyntaxError) throw new ValidationError("Invalid upload JSON");
        throw interrupted;
      });
    }
    try {
      return await Promise.race([lost, send()]);
    } finally {
      writes.delete(interrupt!);
    }
  }
  async function getRun(resource: string) {
    const path = "/runs/" + snapshot.run + "/" + resource;
    const headers = new Headers();
    if (token) headers.set("Authorization", "Bearer " + token);
    else if (identity.kind === "plugin" && snapshot.historyToken)
      headers.set("Authorization", "Bearer " + snapshot.historyToken);
    else if ("key" in identity) headers.set("Authorization", "Bearer " + identity.key);
    else if (!resource.endsWith("/trail") && snapshot.historyToken)
      headers.set("Authorization", "Bearer " + snapshot.historyToken);
    const response = await fetchCore(new URL(path, url), { headers });
    if (!response.ok)
      throw new TransportError(
        (resource.startsWith("maps") ? "Map" : "History") + " HTTP " + response.status,
      );
    return response;
  }
  async function readRun(resource: string, attributed = false): Promise<unknown> {
    if (attributed && snapshot.historyToken && status !== "live")
      throw new TransportError("Disconnected");
    const response = await getRun(resource);
    try {
      return await response.json();
    } catch {
      throw new ValidationError("Invalid history JSON");
    }
  }
  async function workHistory(assetId: string) {
    const body = await history(assetId, "work");
    if (
      !isWorkHistory(body) ||
      body.run !== snapshot.run ||
      body.assetId !== assetId ||
      body.decisions.some((d) =>
        d.type === "reordered" || d.type === "cancelRequested"
          ? "requestedBy" in d !== (identity.kind !== "gateway")
          : d.type === "refused"
            ? identity.kind === "gateway" && "requestedBy" in d
            : d.type === "accepted" && (d.task.assetId !== assetId || !allowedTask(d.task)),
      )
    )
      throw new ValidationError("Invalid work history");
    return body.decisions;
  }
  async function stateAt(assetId: string, at: string) {
    if (!isInstant(at)) throw new ValidationError("Invalid instant");
    const body = await history(assetId, "state?at=" + encodeURIComponent(at));
    if (
      !isAssetState(body) ||
      body.run !== snapshot.run ||
      body.at !== at ||
      body.asset.id !== assetId ||
      body.tasks?.some((task) => task.assetId !== assetId || !allowedTask(task))
    )
      throw new ValidationError("Invalid historical Asset");
    return { asset: body.asset, tasks: body.tasks ?? [] };
  }
  async function trail(assetId: string) {
    const body = await history(assetId, "trail");
    if (!isTrail(body) || body.assetId !== assetId || body.run !== snapshot.run)
      throw new ValidationError("Invalid trail");
    return body;
  }
  return {
    watchObservation(
      sourceId: string,
      thread: number,
      callback: (sighting: Api["Sighting"]) => void,
    ) {
      return observationsChanged.watch(sourceId + "." + thread, callback);
    },
    async sightings(sourceId: string, thread: number) {
      const body = await readRun("observations/" + encodeURIComponent(sourceId) + "/" + thread);
      if (
        !isSightingHistory(body) ||
        body.run !== snapshot.run ||
        body.sourceId !== sourceId ||
        body.thread !== thread ||
        body.sightings.some(
          ({ measurement }) => measurement.sourceId !== sourceId || measurement.thread !== thread,
        )
      )
        throw new ValidationError("Invalid sighting history");
      return body.sightings;
    },
    observation: (sourceId: string, thread: number) => observations.get(sourceId + "." + thread),
    object: (id: string) => objects.get(id),
    watchObject: objectsChanged.watch,
    async upload(input: Api["Upload"], bytes: Uint8Array) {
      if (!isUpload(input)) throw new ValidationError("Invalid upload");
      const body = new FormData();
      body.set("metadata", JSON.stringify(input));
      body.set("content", new Blob([bytes.slice()]));
      const reply = await postRun("objects", input.requestId, body);
      if (!isUploadReply(reply) || reply.requestId !== input.requestId)
        throw new ValidationError("Invalid upload reply");
      return reply;
    },
    async heightAt({ latitude, longitude }: { latitude: number; longitude: number }) {
      const body = await readRun("maps/height?latitude=" + latitude + "&longitude=" + longitude);
      if (!isGroundHeight(body)) throw new ValidationError("Invalid ground height");
      return body.height;
    },
    async terrainTile(z: number, x: number, y: number) {
      const response = await getRun("maps/terrain/" + z + "/" + x + "/" + y);
      return new Uint8Array(await response.arrayBuffer());
    },
    async vectorTile(z: number, x: number, y: number) {
      const response = await getRun("maps/tiles/" + z + "/" + x + "/" + y);
      return new Uint8Array(await response.arrayBuffer());
    },
    async mapInfo() {
      const info = await readRun("maps");
      if (!isMapInfo(info)) throw new ValidationError("Invalid map information");
      return info;
    },
    async mapProviders() {
      const providers = await readRun("maps/providers");
      if (!isMapProviders(providers)) throw new ValidationError("Invalid providers");
      return providers;
    },
    async setMapProviders(input: Api["SetMapProviders"]) {
      if (!isSetMapProviders(input)) throw new ValidationError("Invalid provider selection");
      const reply = await postRun("maps/providers", input.requestId, JSON.stringify(input));
      if (!isMapProvidersReply(reply) || reply.requestId !== input.requestId)
        throw new ValidationError("Invalid provider reply");
      return reply;
    },
    async download(objectId: string) {
      if (!isObjectId(objectId)) throw new ValidationError("Invalid Object ID");
      const response = await getRun("objects/" + encodeURIComponent(objectId));
      return new Uint8Array(await response.arrayBuffer());
    },
    feature: (id: string) => features.get(id),
    watchFeature: featuresChanged.watch,
    watchArea: (callback: (value: Api["OperatingArea"]) => void) =>
      areaChanged.watch("area", callback),
    picture: (): Records => ({
      ...(area && { area }),
      ...(objects.size && { objects: [...objects.values()] }),
      ...(features.size && { features: [...features.values()] }),
      ...(observations.size && { observations: [...observations.values()] }),
      ...(controls.size && { pluginControls: [...controls.values()] }),
      ...(jobs.size && { jobs: [...jobs.values()] }),
      ...(plugins.size && { plugins: [...plugins.values()] }),
      gateways: [...gateways.values()],
      assets: [...assets.values()],
      tasks: [...tasks.values()],
    }),
    trail,
    stateAt,
    async assetAt(assetId: string, at: string) {
      return (await stateAt(assetId, at)).asset;
    },
    workHistory,
    async jobResults(jobId: string) {
      if (!isJobId(jobId)) throw new ValidationError("Invalid Job ID");
      const body = await readRun("jobs/" + jobId + "/results");
      if (!isJobResults(body) || body.run !== snapshot.run || body.jobId !== jobId)
        throw new ValidationError("Invalid Job results");
      return body.results;
    },
    async replaceJobResults(jobId: string, input: Api["ReplaceJobResults"]) {
      if (!isJobId(jobId) || !isReplaceJobResults(input))
        throw new ValidationError("Invalid Job results");
      const reply = await postRun(
        "jobs/" + jobId + "/results",
        input.requestId,
        JSON.stringify(input),
      );
      if (
        !isJobResultsReply(reply) ||
        reply.requestId !== input.requestId ||
        (reply.type === "accepted" && reply.jobId !== jobId)
      )
        throw new ValidationError("Invalid Job results reply");
      return reply;
    },
    async featureHistory(featureId: string) {
      const body = await readRun("features/" + encodeURIComponent(featureId), true);
      if (
        !isFeatureHistory(body) ||
        body.run !== snapshot.run ||
        body.featureId !== featureId ||
        body.events.some(
          (event) => event.feature.id !== featureId || !allowedFeature(event.feature),
        )
      )
        throw new ValidationError("Invalid feature history");
      return body.events;
    },
    get outage() {
      return outage;
    },
    get activityCount() {
      return activityCount;
    },
    async activity(range?: ActivityRange) {
      if (range && range.run !== snapshot.run) throw new ValidationError("Different Run");
      const query = range ? "?after=" + range.after + "&through=" + range.through : "";
      const body = await readRun("activity" + query);
      const { session } = snapshot;
      if (
        session.kind !== "interface" ||
        !isActivity(body) ||
        body.run !== snapshot.run ||
        (session.role !== "admin" && body.events.some((event) => event.type === "management"))
      )
        throw new ValidationError("Invalid activity");
      return body.events;
    },
    queueDiffers(assetId: string) {
      const asset = assets.get(assetId);
      if (!asset) return;
      const confirmed = asset.queue?.taskIds ?? [];
      return (
        asset.wantedQueue.length !== confirmed.length ||
        asset.wantedQueue.some((id, index) => id !== confirmed[index])
      );
    },
    outstandingCancellations,
    delivery(assetId: string) {
      const { session } = snapshot;
      if (
        status !== "live" ||
        session.kind !== "gateway" ||
        !gateways.get(session.id)?.assetIds.includes(assetId)
      )
        return;
      const asset = assets.get(assetId)!;
      const cancellations = outstandingCancellations(assetId);
      return {
        ...(cancellations.length && { cancellations }),
        // A displaced Task can still be wanted while its outcome is unknown.
        tasks: asset.wantedQueue
          .map((id) => tasks.get(id)!)
          .filter((task) => task.execution.state !== "running" || task.id === asset.running?.taskId),
        requestedSettings: asset.requestedSettings,
      };
    },
    task: (id: string) => tasks.get(id),
    watchTask: tasksChanged.watch,
    watchAsset: assetsChanged.watch,
    get lastThread() {
      return snapshot.lastThread;
    },
    plugin: (id: string) => plugins.get(id),
    mayCommandAssets: (id: string) => controls.get(id)?.mayCommandAssets,
    watchPluginControl: controlsChanged.watch,
    job: (id: string) => jobs.get(id),
    watchJob: jobsChanged.watch,
    watchAssignedJobs(callback: (job: Api["AttributedJob"]) => void) {
      assignedJobs.add(callback);
      return () => assignedJobs.delete(callback);
    },
    watchPlugin: pluginsChanged.watch,
    watchGateway: gatewaysChanged.watch,
    watchManagement(callback: (message: Api["Management"]) => void) {
      management.add(callback);
      return () => management.delete(callback);
    },
    watchLateReport: lateReports.watch,
    get session() {
      return snapshot.session;
    },
    get run() {
      return snapshot.run;
    },
    get mode() {
      return snapshot.mode;
    },
    asset: (id: string) => assets.get(id),
    gateway: (id: string) => gateways.get(id),
    request,
    status: (): Status => status,
    watchPicture(callback: () => void) {
      pictureChanged.add(callback);
      callback();
      return () => {
        pictureChanged.delete(callback);
      };
    },
    watchStatus(callback: (status: Status) => void) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    close: () => {
      if (status === "closed") return;
      clearTimeout(retry);
      change("closed");
      end();
    },
  };
}
