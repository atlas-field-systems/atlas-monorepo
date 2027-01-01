import * as api from "@atlas-field-systems/api";
import type { Api, Records, Reply } from "@atlas-field-systems/api";

export class ValidationError extends Error {}
export class AuthenticationError extends Error {}
export class TransportError extends Error {
  constructor(message: string, readonly outcome?: "unknown" | "unsent", readonly requestId?: string) {
    super(message);
  }
}
class ProgramBusy extends TransportError {}
export class VersionError extends Error {
  readonly clientVersion = api.version;
  readonly update: "core" | Api["Connect"]["kind"];
  constructor(readonly coreVersion: number, kind: Api["Connect"]["kind"]) {
    const update = coreVersion < api.version ? "core" : kind;
    const component = {
      plugin: "the client (Plugin)", core: "Core", interface: "Interface", gateway: "the client (Gateway)",
    };
    super(`Core API ${coreVersion}, client API ${api.version}. Update ${component[update]}.`);
    this.update = update;
  }
}

function endpoint(url: string, path = url) {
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
async function post(url: string, path: string, input: Api["Login"] | string) {
  const response = await fetchCore(endpoint(url, path), {
    method: "POST", redirect: "error",
    ...(typeof input === "string"
      ? { headers: { Authorization: "Bearer " + input } }
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
  });
  if (response.status === 401) throw new AuthenticationError("Sign in required");
  if (!response.ok) throw new TransportError("HTTP " + response.status);
  return response;
}
function sessionKey(url: string) {
  return "atlas:" + endpoint(url, "/").origin;
}
function savedSession(url: string) {
  if (typeof window !== "undefined") return window.sessionStorage.getItem(sessionKey(url)) ?? undefined;
}
function forget(url: string, token: string) {
  if (savedSession(url) === token) window.sessionStorage.removeItem(sessionKey(url));
}
export async function login(url: string, username: string, password: string) {
  const input = { username, password };
  if (!api.isLogin(input)) throw new ValidationError("Invalid credentials");
  const result: unknown = await (await post(url, "/login", input)).json();
  if (!api.isSignedIn(result)) throw new ValidationError("Invalid login reply");
  if (typeof window !== "undefined") window.sessionStorage.setItem(sessionKey(url), result.token);
  return result.token;
}
export async function logout(url: string, token = savedSession(url)) {
  if (!token) throw new AuthenticationError("Sign in required");
  await post(url, "/logout", token);
  forget(url, token);
}
type ConnectOptions = { onVersionMismatch?: (error: VersionError) => void; signal?: AbortSignal };
export async function resume(url: string, name: string, token = savedSession(url), options?: ConnectOptions) {
  if (!token) throw new AuthenticationError("Sign in required");
  return connect(url, { kind: "interface", name, token }, options);
}

export type ActivityRange = { run: string; after: number; through: number };
export type Outage = ActivityRange & { count: number; durationMs: number };
export type Status = "live" | "stale" | "closed";
type IdentityOf<T> = T extends Api["TicketConnect"] ? { kind: "interface"; name: string; token: string }
  : Omit<T, "version" | "type">;
type Identity = IdentityOf<Api["Connect"]>;

export async function connect(url: string, identity: Identity, options: ConnectOptions = {}) {
  const { signal, onVersionMismatch } = options;
  const canResume = identity.kind === "plugin" ||
    (identity.kind === "gateway" && ("key" in identity || identity.gatewayId));
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await open(url, identity, options);
    } catch (error) {
      if (error instanceof VersionError && identity.kind === "interface") onVersionMismatch?.(error);
      else if (!(error instanceof ProgramBusy && canResume)) throw error;
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const stop = () => { clearTimeout(timer); reject(signal?.reason); };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", stop);
          resolve();
        }, 1000);
        signal?.addEventListener("abort", stop, { once: true });
      });
    }
  }
}

function watches<T>() {
  type Callback = (value: T) => void;
  const listeners = new Map<string, Set<Callback>>();
  return {
    watch: (id: string, callback: Callback) => {
      const callbacks = listeners.get(id) ?? new Set<Callback>();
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

type Batch = Api["Snapshot"] | Api["Update"];
const byId = (value: { id: string }) => value.id;
const threadKey = (sourceId: string, thread: number) => sourceId + "." + thread;

function collection<T>(read: (records: Records) => T[] | undefined, key: (value: T) => string, after?: (value: T) => void) {
  const rows = new Map<string, T>();
  const change = watches<T>();
  return {
    get: (id: string) => rows.get(id),
    get size() { return rows.size; },
    all: () => [...rows.values()],
    watch: change.watch,
    apply({ type, records }: Batch) {
      if (type === "snapshot") rows.clear();
      for (const value of read(records) ?? []) rows.set(key(value), value);
    },
    notify(records: Records) {
      for (const value of read(records) ?? []) {
        change.notify(key(value), value);
        after?.(value);
      }
    },
  };
}

function admin(session: Api["Session"]) {
  return session.kind === "interface" && session.role === "admin";
}
function unexpectedReply(reply: Reply, { session, mode, run }: Api["Snapshot"]) {
  if (reply.type === "refused") return;
  if (("key" in reply || "keys" in reply) && (!admin(session) || mode !== "normal")) return "program key reply";
  if ("managementId" in reply && !admin(session)) return "management acceptance";
  if ("status" in reply && session.kind !== "interface") return "service status";
  if ("devices" in reply && (session.kind !== "interface" || session.role === "observer")) return "device list";
  if ("inspection" in reply && (!admin(session) || reply.inspection.run !== run)) return "Run inspection";
}

function closeError({ code, reason }: CloseEvent, kind: Identity["kind"], joining: boolean) {
  if (code === 1008 && joining && kind === "plugin")
    return new ValidationError(reason || "Invalid Plugin registration");
  if (code === 4009) return new ProgramBusy(reason);
  if (code !== 4001) return new TransportError(reason || "Connection lost.");
  return new AuthenticationError({
    interface: reason || "Sign in required", plugin: "Invalid Plugin key", gateway: "Invalid Gateway key",
  }[kind]);
}

type Connection =
  | { status: "live"; socket: WebSocket }
  | { status: "stale"; lostAt: number; retry: ReturnType<typeof setTimeout> }
  | { status: "closed" };

async function open(url: string, identity: Identity, { signal, onVersionMismatch }: ConnectOptions) {
  const { kind, name } = identity;
  const token = "token" in identity ? identity.token : undefined;
  const hello = { ...("token" in identity ? { kind, name } : identity), type: "connect", version: api.version };
  if (token ? !api.isRequestId(name) : !api.isConnect(hello)) throw new ValidationError("Invalid identification");
  const target = endpoint(url);
  target.protocol = "wss:";

  let connection: Connection;
  let snapshot: Api["Snapshot"];
  let activityCount: number | undefined;
  let outage: Outage | undefined;
  let end: () => void;
  const listeners = new Set<(status: Status) => void>();
  const pictureChanged = new Set<() => void>();
  const assignedJobs = new Set<(job: Api["AttributedJob"]) => void>();
  const management = new Set<(message: Api["Management"]) => void>();
  const lateReports = watches<Api["LateReport"]>();
  const areaChanged = watches<Api["OperatingArea"]>();
  let area: Api["OperatingArea"] | undefined;
  const observations = collection(r => r.observations, ({ measurement }) => threadKey(measurement.sourceId, measurement.thread));
  const objects = collection(r => r.objects, byId);
  const features = collection(r => r.features, byId);
  const tasks = collection(r => r.tasks, byId);
  const controls = collection(r => r.pluginControls, c => c.pluginId);
  const jobs = collection(r => r.jobs, byId, job => {
    const { session } = snapshot;
    if (session.kind === "plugin" && job.pluginId === session.id && "attribution" in job)
      for (const listener of assignedJobs) listener(job);
  });
  const plugins = collection(r => r.plugins, byId);
  const gateways = collection(r => r.gateways, byId);
  const assets = collection(r => r.assets, byId);
  const collections = [observations, objects, features, tasks, controls, jobs, plugins, gateways, assets];

  const attributed = [["tasks", "Task"], ["objects", "Object"], ["features", "feature"], ["jobs", "Job"]] as const;
  const wrongView = (value: object) => ("attribution" in value) !== (kind !== "gateway");
  function unexpectedView({ records, activityCount }: Batch, session: Api["Session"]) {
    if (session.kind !== kind) return "session";
    if (kind !== "interface" && activityCount !== undefined) return "activity";
    if (records.pluginControls?.some(c => session.kind === "plugin" ? session.id !== c.pluginId : !admin(session)))
      return "Plugin permission";
    if (records.gateways.some(g => "fieldlink" in g && ("settings" in g) !== admin(session))) return "Gateway view";
    for (const [key, label] of attributed)
      if (records[key]?.some(wrongView)) return label + " view";
  }

  function apply(batch: Batch) {
    activityCount = batch.activityCount;
    if (batch.type === "snapshot" || batch.records.area) area = batch.records.area;
    // Watchers must see the entire batch, even when a new snapshot removes records.
    for (const table of collections) table.apply(batch);
    if (batch.records.area) areaChanged.notify("area", batch.records.area);
    for (const table of collections) table.notify(batch.records);
    for (const listener of pictureChanged) listener();
  }
  function change(next: Connection, batch?: Api["Snapshot"]) {
    connection = next;
    if (batch) apply(batch);
    // A watcher can close the client while reading the replacement snapshot.
    if (connection !== next) return;
    for (const listener of listeners) listener(next.status);
  }
  const writes = new Set<() => void>();
  const pending = new Map<string, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();
  function request(input: Api["Request"]): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (!api.isRequest(input)) throw new ValidationError(api.invalidRequest(input));
      if (pending.has(input.requestId)) throw new ValidationError("Duplicate request ID");
      if (connection.status !== "live" || connection.socket.readyState !== WebSocket.OPEN)
        throw new TransportError("Disconnected", "unsent", input.requestId);
      pending.set(input.requestId, { resolve, reject });
      connection.socket.send(JSON.stringify(input));
    });
  }

  await new Promise<void>((resolve, reject) => {
    function attempt(previous?: Api["Snapshot"]) {
      const peer = new WebSocket(target);
      let phase: "joining" | "ready" | "ended" = "joining";
      let silence: ReturnType<typeof setTimeout>;
      const stop = () => fail(signal?.reason);
      if (!previous) signal?.addEventListener("abort", stop, { once: true });
      function reset() {
        clearTimeout(silence);
        silence = setTimeout(() => fail(new TransportError("Heartbeat lost.")), 5000);
      }
      function fail(error: unknown, terminal = false) {
        if (phase === "ended") return;
        const initial = !previous && phase === "joining";
        phase = "ended";
        clearTimeout(silence);
        signal?.removeEventListener("abort", stop);
        peer.close();
        if (initial) return reject(error);
        const reason = error instanceof Error ? error.message : String(error);
        for (const [id, call] of pending)
          call.reject(new TransportError(`${reason} Request outcome unknown.`, "unknown", id));
        pending.clear();
        for (const interrupt of writes) interrupt();
        if (connection.status === "closed") return;
        if (terminal || error instanceof ValidationError) return change({ status: "closed" });
        const retry = setTimeout(() => attempt(snapshot), 1000);
        if (connection.status === "live") change({ status: "stale", lostAt: performance.now(), retry });
        else connection.retry = retry;
      }
      end = () => fail(new TransportError("Closed."), true);
      reset();
      peer.onopen = async () => {
        if (token) {
          try {
            const ticket: unknown = await (await post(url, "/ticket", token)).json();
            if (!api.isLiveTicket(ticket) || kind !== "interface") return invalid("Invalid live ticket or identification");
            if (phase !== "ended") peer.send(JSON.stringify({ ...hello, ...ticket }));
          } catch (error) {
            if (error instanceof AuthenticationError) forget(url, token);
            fail(error, error instanceof AuthenticationError);
          }
        } else if (phase !== "ended") {
          const resume = !("key" in identity) && previous?.session.kind === "gateway";
          peer.send(JSON.stringify(resume ? { ...hello, gatewayId: previous.session.id, previousRun: previous.run } : hello));
        }
      };
      peer.onclose = event => {
        if (token && event.code === 4001) forget(url, token);
        fail(closeError(event, kind, phase === "joining"), event.code === 4004 || event.code === 4001);
      };
      peer.onerror = () => fail(new TransportError("Connection failed."));
      const invalid = (reason: string) => fail(new ValidationError(reason));
      peer.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (phase === "ended") return;
        let message: unknown;
        try {
          if (typeof data !== "string") return invalid("Invalid JSON");
          message = JSON.parse(data);
        } catch {
          return invalid("Invalid JSON");
        }
        if (!api.isServerMessage(message)) return invalid("Invalid response");
        if (message.type === "versionMismatch") {
          const error = new VersionError(message.version, kind);
          if (previous || phase === "ready") onVersionMismatch?.(error);
          return fail(error, kind !== "interface");
        }
        if (phase === "joining" && message.type !== "snapshot") return invalid("Expected initial snapshot");
        if (message.type === "snapshot" || message.type === "update") {
          const issue = unexpectedView(message, message.type === "snapshot" ? message.session : snapshot.session);
          if (issue) return invalid("Unexpected " + issue);
        }
        switch (message.type) {
          case "management":
            if (kind !== "gateway") return invalid("Unexpected management");
            for (const listener of management) listener(message);
            return;
          case "heartbeat":
            reset();
            peer.send(JSON.stringify({ type: "heartbeat" }));
            return;
          case "snapshot": {
            if (phase === "ready") return invalid("Duplicate snapshot");
            if (kind === "gateway" && message.historyToken) return invalid("Unexpected session");
            phase = "ready";
            signal?.removeEventListener("abort", stop);
            reset();
            const { run, activityCount: through } = message;
            outage = previous?.run === run && activityCount !== undefined && through !== undefined && connection.status === "stale"
              ? { run, after: activityCount, through, count: through - activityCount, durationMs: Math.round(performance.now() - connection.lostAt) }
              : undefined;
            snapshot = message;
            change({ status: "live", socket: peer }, message);
            return resolve();
          }
          case "update": {
            apply(message);
            const late = message.lateReport;
            if (late) lateReports.notify("pluginId" in late ? late.pluginId : late.assetId, late);
            return;
          }
          case "accepted":
          case "refused": {
            const issue = unexpectedReply(message, snapshot);
            if (issue) return invalid("Unexpected " + issue);
            pending.get(message.requestId)?.resolve(message);
            pending.delete(message.requestId);
          }
        }
      };
    }
    attempt();
  });

  async function postRun<T extends { requestId: string }>(
    resource: string, requestId: string, body: FormData | string,
    valid: (value: unknown) => value is T, label: string,
  ): Promise<T> {
    if (connection.status !== "live" || !snapshot.uploadToken)
      throw new TransportError("Disconnected", "unsent", requestId);
    const headers = new Headers({ Authorization: "Bearer " + snapshot.uploadToken });
    if (typeof body === "string") headers.set("Content-Type", "application/json");
    const controller = new AbortController();
    const interrupted = new TransportError("Write interrupted", "unknown", requestId);
    const lost = new Promise<never>((_, reject) =>
      controller.signal.addEventListener("abort", () => reject(interrupted)));
    const interrupt = () => controller.abort();
    writes.add(interrupt);
    try {
      const path = new URL(`/runs/${snapshot.run}/${resource}`, url);
      const response = await Promise.race([lost, fetch(path, { method: "POST", headers, body, signal: controller.signal })]);
      if (!response.ok) throw new TransportError("Write HTTP " + response.status, "unknown", requestId);
      const reply: unknown = await Promise.race([lost, response.json()]);
      if (!valid(reply) || reply.requestId !== requestId) throw new ValidationError("Invalid " + label + " reply");
      return reply;
    } catch (error) {
      if (error instanceof ValidationError || error instanceof TransportError) throw error;
      if (error instanceof SyntaxError) throw new ValidationError("Invalid upload JSON");
      throw interrupted;
    } finally {
      writes.delete(interrupt);
    }
  }

  async function getRun(resource: string) {
    const { run, historyToken } = snapshot;
    const credential = token ?? (kind === "plugin" && historyToken ? historyToken :
      "key" in identity ? identity.key : resource.endsWith("/trail") ? undefined : historyToken);
    const headers = new Headers();
    if (credential) headers.set("Authorization", "Bearer " + credential);
    const response = await fetchCore(new URL(`/runs/${run}/${resource}`, url), { headers });
    if (!response.ok)
      throw new TransportError((resource.startsWith("maps") ? "Map" : "History") + " HTTP " + response.status);
    return response;
  }
  async function bytes(resource: string) {
    return new Uint8Array(await (await getRun(resource)).arrayBuffer());
  }
  async function read<T extends object>(
    resource: string, valid: (value: unknown) => value is T, label: string, attributed = false,
  ) {
    if (attributed && snapshot.historyToken && connection.status !== "live")
      throw new TransportError("Disconnected");
    const response = await getRun(resource);
    const body: unknown = await response.json().catch(() => { throw new ValidationError("Invalid history JSON"); });
    if (!valid(body) || ("run" in body && body.run !== snapshot.run)) throw new ValidationError("Invalid " + label);
    return body;
  }
  const assetPath = (id: string) => "assets/" + encodeURIComponent(id) + "/";
  async function stateAt(assetId: string, at: string) {
    if (!api.isInstant(at)) throw new ValidationError("Invalid instant");
    const body = await read(assetPath(assetId) + "state?at=" + encodeURIComponent(at), api.isAssetState, "historical Asset", true);
    if (body.at !== at || body.asset.id !== assetId || body.tasks?.some(t => t.assetId !== assetId || wrongView(t)))
      throw new ValidationError("Invalid historical Asset");
    return { asset: body.asset, tasks: body.tasks ?? [] };
  }
  function outstandingCancellations(assetId: string) {
    return tasks.all().filter(t => t.assetId === assetId && t.execution.cancelRequested).map(t => t.id);
  }

  return {
    get session() { return snapshot.session; },
    get run() { return snapshot.run; },
    get mode() { return snapshot.mode; },
    get lastThread() { return snapshot.lastThread; },
    get outage() { return outage; },
    get activityCount() { return activityCount; },
    request,
    status: (): Status => connection.status,
    watchStatus(callback: (status: Status) => void) {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    close() {
      if (connection.status === "closed") return;
      if (connection.status === "stale") clearTimeout(connection.retry);
      change({ status: "closed" });
      end();
    },
    picture: (): Records => {
      const records: Records = { gateways: gateways.all(), assets: assets.all(), tasks: tasks.all() };
      if (area) records.area = area;
      function include<K extends keyof Records>(key: K, table: { size: number; all(): Records[K] }) {
        if (table.size) records[key] = table.all();
      }
      include("objects", objects);
      include("features", features);
      include("observations", observations);
      include("pluginControls", controls);
      include("jobs", jobs);
      include("plugins", plugins);
      return records;
    },
    watchPicture(callback: () => void) {
      pictureChanged.add(callback);
      callback();
      return () => { pictureChanged.delete(callback); };
    },
    asset: assets.get,
    watchAsset: assets.watch,
    gateway: gateways.get,
    watchGateway: gateways.watch,
    task: tasks.get,
    watchTask: tasks.watch,
    object: objects.get,
    watchObject: objects.watch,
    feature: features.get,
    watchFeature: features.watch,
    plugin: plugins.get,
    watchPlugin: plugins.watch,
    mayCommandAssets: (id: string) => controls.get(id)?.mayCommandAssets,
    watchPluginControl: controls.watch,
    job: jobs.get,
    watchJob: jobs.watch,
    watchLateReport: lateReports.watch,
    watchArea: (callback: (value: Api["OperatingArea"]) => void) => areaChanged.watch("area", callback),
    observation: (sourceId: string, thread: number) => observations.get(threadKey(sourceId, thread)),
    watchObservation(sourceId: string, thread: number, callback: (sighting: Api["Sighting"]) => void) {
      return observations.watch(threadKey(sourceId, thread), callback);
    },
    watchAssignedJobs(callback: (job: Api["AttributedJob"]) => void) {
      assignedJobs.add(callback);
      return () => assignedJobs.delete(callback);
    },
    watchManagement(callback: (message: Api["Management"]) => void) {
      management.add(callback);
      return () => management.delete(callback);
    },

    async sightings(sourceId: string, thread: number) {
      const resource = "observations/" + encodeURIComponent(sourceId) + "/" + thread;
      const body = await read(resource, api.isSightingHistory, "sighting history");
      if (body.sourceId !== sourceId || body.thread !== thread ||
          body.sightings.some(({ measurement: m }) => m.sourceId !== sourceId || m.thread !== thread))
        throw new ValidationError("Invalid sighting history");
      return body.sightings;
    },
    async upload(input: Api["Upload"], bytes: Uint8Array) {
      if (!api.isUpload(input)) throw new ValidationError("Invalid upload");
      const body = new FormData();
      body.set("metadata", JSON.stringify(input));
      body.set("content", new Blob([bytes.slice()]));
      return postRun("objects", input.requestId, body, api.isUploadReply, "upload");
    },
    async download(objectId: string) {
      if (!api.isObjectId(objectId)) throw new ValidationError("Invalid Object ID");
      return bytes("objects/" + encodeURIComponent(objectId));
    },
    async heightAt({ latitude, longitude }: { latitude: number; longitude: number }) {
      const path = `maps/height?latitude=${latitude}&longitude=${longitude}`;
      return (await read(path, api.isGroundHeight, "ground height")).height;
    },
    terrainTile: (z: number, x: number, y: number) => bytes(`maps/terrain/${z}/${x}/${y}`),
    vectorTile: (z: number, x: number, y: number) => bytes(`maps/tiles/${z}/${x}/${y}`),
    mapInfo: () => read("maps", api.isMapInfo, "map information"),
    mapProviders: () => read("maps/providers", api.isMapProviders, "providers"),
    async setMapProviders(input: Api["SetMapProviders"]) {
      if (!api.isSetMapProviders(input)) throw new ValidationError("Invalid provider selection");
      return postRun("maps/providers", input.requestId, JSON.stringify(input), api.isMapProvidersReply, "provider");
    },
    async trail(assetId: string) {
      const body = await read(assetPath(assetId) + "trail", api.isTrail, "trail");
      if (body.assetId !== assetId) throw new ValidationError("Invalid trail");
      return body;
    },
    stateAt,
    async assetAt(assetId: string, at: string) {
      return (await stateAt(assetId, at)).asset;
    },
    async workHistory(assetId: string) {
      const { assetId: id, decisions } = await read(assetPath(assetId) + "work", api.isWorkHistory, "work history", true);
      if (id !== assetId || decisions.some(d => {
        if (d.type === "accepted") return d.task.assetId !== assetId || wrongView(d.task);
        if (d.type === "cancelRequested" || d.type === "reordered") return ("requestedBy" in d) !== (kind !== "gateway");
        return d.type === "refused" && kind === "gateway" && "requestedBy" in d;
      })) throw new ValidationError("Invalid work history");
      return decisions;
    },
    async jobResults(jobId: string) {
      if (!api.isJobId(jobId)) throw new ValidationError("Invalid Job ID");
      const body = await read(`jobs/${jobId}/results`, api.isJobResults, "Job results");
      if (body.jobId !== jobId) throw new ValidationError("Invalid Job results");
      return body.results;
    },
    async replaceJobResults(jobId: string, input: Api["ReplaceJobResults"]) {
      if (!api.isJobId(jobId) || !api.isReplaceJobResults(input)) throw new ValidationError("Invalid Job results");
      const reply = await postRun(`jobs/${jobId}/results`, input.requestId, JSON.stringify(input), api.isJobResultsReply, "Job results");
      if (reply.type === "accepted" && reply.jobId !== jobId) throw new ValidationError("Invalid Job results reply");
      return reply;
    },
    async featureHistory(featureId: string) {
      const body = await read("features/" + encodeURIComponent(featureId), api.isFeatureHistory, "feature history", true);
      if (body.featureId !== featureId || body.events.some(e => e.feature.id !== featureId || wrongView(e.feature)))
        throw new ValidationError("Invalid feature history");
      return body.events;
    },
    async activity(range?: ActivityRange) {
      if (range && range.run !== snapshot.run) throw new ValidationError("Different Run");
      const query = range ? `?after=${range.after}&through=${range.through}` : "";
      const { events } = await read("activity" + query, api.isActivity, "activity");
      const { session } = snapshot;
      if (session.kind !== "interface" || (!admin(session) && events.some(event => event.type === "management")))
        throw new ValidationError("Invalid activity");
      return events;
    },
    queueDiffers(assetId: string) {
      const asset = assets.get(assetId);
      if (!asset) return;
      const confirmed = asset.queue?.taskIds ?? [];
      return asset.wantedQueue.length !== confirmed.length || asset.wantedQueue.some((id, i) => id !== confirmed[i]);
    },
    outstandingCancellations,
    delivery(assetId: string) {
      const { session } = snapshot;
      if (connection.status !== "live" || session.kind !== "gateway" || !gateways.get(session.id)?.assetIds.includes(assetId))
        return;
      const asset = assets.get(assetId)!;
      const cancellations = outstandingCancellations(assetId);
      return {
        ...(cancellations.length && { cancellations }),
        // A displaced Task can still be wanted while its outcome is unknown.
        tasks: asset.wantedQueue.map(id => tasks.get(id)!)
          .filter(task => task.execution.state !== "running" || task.id === asset.running?.taskId),
        requestedSettings: asset.requestedSettings,
      };
    },
  };
}
