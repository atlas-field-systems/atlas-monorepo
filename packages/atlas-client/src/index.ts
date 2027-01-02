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
export type Unsent<R = Api["Request"]> = R extends unknown ? Omit<R, "requestId"> : never;

function notify<T extends unknown[]>(listeners: Iterable<(...values: T) => void>, ...values: T) {
  for (const listener of listeners) listener(...values);
}
function watch<T>(listeners: Set<T>, listener: T) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function watches<T>() {
  type Listener = (value: T) => void;
  const listeners = new Map<string, Set<Listener>>();
  return {
    watch: (id: string, listener: Listener) => {
      const group = listeners.get(id) ?? new Set<Listener>();
      listeners.set(id, group);
      group.add(listener);
      return () => {
        if (group.delete(listener) && !group.size) listeners.delete(id);
      };
    },
    notify(id: string, value: T) {
      notify(listeners.get(id) ?? [], value);
    },
  };
}

type Batch = Api["Snapshot"] | Api["Update"];
type Welcome = Omit<Api["Snapshot"], "records" | "activityCount">;
const byId = (value: { id: string }) => value.id;
const threadKey = (sourceId: string, thread: number) => sourceId + "." + thread;

// Index each changed record once. A list stays valid until a row in its own table changes.
type Tables = Required<Omit<Records, "area">>;
type Row<K extends keyof Tables> = Tables[K][number];
function collection<K extends keyof Tables>(field: K, key: (value: Row<K>) => string, after?: (value: Row<K>) => void) {
  type T = Row<K>;
  const rows = new Map<string, T>();
  const change = watches<T>();
  let list: readonly T[] | undefined;
  return {
    field,
    get: (id: string) => rows.get(id),
    get current() { return list ??= Object.freeze([...rows.values()]); },
    watch: change.watch,
    apply({ type, records }: Batch) {
      if (type === "snapshot") rows.clear();
      const entries = records[field] ?? [];
      list = undefined;
      for (const value of entries) rows.set(key(value), value);
      return () => {
        for (const value of entries) {
          change.notify(key(value), value);
          after?.(value);
        }
      };
    },
  };
}

function admin(session: Api["Session"]) {
  return session.kind === "interface" && session.role === "admin";
}
function unexpectedReply(reply: Reply, { session, mode, run }: Welcome) {
  if (reply.type === "refused") return;
  if (("key" in reply || "keys" in reply) && (!admin(session) || mode !== "normal")) return "program key reply";
  if ("accounts" in reply && (!admin(session) || mode !== "normal")) return "account list";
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
  | { status: "live"; socket: WebSocket; signal: AbortSignal }
  | { status: "stale"; lostAt: number }
  | { status: "closed" };

export async function connect(url: string, identity: Identity, { signal, onVersionMismatch }: ConnectOptions = {}) {
  signal?.throwIfAborted();
  const canResume = identity.kind === "plugin" ||
    (identity.kind === "gateway" && ("key" in identity || identity.gatewayId));
  const { kind, name } = identity;
  const token = "token" in identity ? identity.token : undefined;
  const hello = { ...("token" in identity ? { kind, name } : identity), type: "connect", version: api.version };
  if (token ? !api.isRequestId(name) : !api.isConnect(hello)) throw new ValidationError("Invalid identification");
  const target = endpoint(url);
  target.protocol = "wss:";

  let connection: Connection;
  let snapshot: Welcome;
  let activityCount: number | undefined;
  let outage: Outage | undefined;
  let end: () => void;
  const statuses = new Set<(value: Status) => void>();
  const pictures = new Set<() => void>();
  const assignedJobs = new Set<(job: Api["AttributedJob"]) => void>();
  const management = new Set<(message: Api["Management"]) => void>();
  const lateReports = watches<Api["LateReport"]>();
  const areas = new Set<(area: Api["OperatingArea"]) => void>();
  let area: Api["OperatingArea"] | undefined;
  const observations = collection("observations", ({ measurement }) => threadKey(measurement.sourceId, measurement.thread));
  const objects = collection("objects", byId);
  const features = collection("features", byId);
  const tasks = collection("tasks", byId);
  const controls = collection("pluginControls", c => c.pluginId);
  const jobs = collection("jobs", byId, job => {
    const { session } = snapshot;
    if (session.kind === "plugin" && job.pluginId === session.id && "attribution" in job)
      notify(assignedJobs, job);
  });
  const plugins = collection("plugins", byId);
  const gateways = collection("gateways", byId);
  const assets = collection("assets", byId);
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
    const changes = [];
    for (const table of collections)
      if (batch.type === "snapshot" || batch.records[table.field]?.length) changes.push(table.apply(batch));
    if (batch.records.area) notify(areas, batch.records.area);
    notify(changes);
    notify(pictures);
  }
  function change(next: Connection, batch?: Api["Snapshot"]) {
    connection = next;
    if (batch) apply(batch);
    // A watcher can close the client while reading the replacement snapshot.
    if (connection !== next) return;
    notify(statuses, next.status);
  }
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

  let retry: ReturnType<typeof setTimeout>;
  await new Promise<void>((resolve, reject) => {
    function stop() {
      clearTimeout(retry);
      reject(signal?.reason);
      end();
    }
    function attempt(previous?: Welcome) {
      const peer = new WebSocket(target);
      const lifetime = new AbortController();
      let phase: "joining" | "ready" | "ended" = "joining";
      let silence: ReturnType<typeof setTimeout>;
      function reset() {
        clearTimeout(silence);
        silence = setTimeout(() => fail(new TransportError("Heartbeat lost.")), 5000);
      }
      function fail(error: unknown, terminal = false) {
        if (phase === "ended") return;
        const initial = !previous && phase === "joining";
        phase = "ended";
        clearTimeout(silence);
        peer.close();
        if (initial) {
          const mismatch = error instanceof VersionError && kind === "interface";
          if (!mismatch && !(error instanceof ProgramBusy && canResume)) {
            signal?.removeEventListener("abort", stop);
            return reject(error);
          }
          retry = setTimeout(attempt, 1000);
          if (mismatch) onVersionMismatch?.(error);
          return;
        }
        const reason = error instanceof Error ? error.message : String(error);
        for (const [id, call] of pending)
          call.reject(new TransportError(`${reason} Request outcome unknown.`, "unknown", id));
        pending.clear();
        lifetime.abort();
        if (connection.status === "closed") return;
        if (terminal || error instanceof ValidationError) return change({ status: "closed" });
        retry = setTimeout(() => attempt(snapshot), 1000);
        if (connection.status === "live") change({ status: "stale", lostAt: performance.now() });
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
            notify(management, message);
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
            const { records, activityCount: through, ...welcome } = message;
            const { run } = welcome;
            outage = previous?.run === run && activityCount !== undefined && through !== undefined && connection.status === "stale"
              ? { run, after: activityCount, through, count: through - activityCount, durationMs: Math.round(performance.now() - connection.lostAt) }
              : undefined;
            snapshot = welcome;
            change({ status: "live", socket: peer, signal: lifetime.signal }, message);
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
    signal?.addEventListener("abort", stop, { once: true });
  });

  async function postRun<T extends { requestId: string }>(
    resource: string, requestId: string, body: FormData | string,
    valid: (value: unknown) => value is T, label: string,
  ): Promise<T> {
    if (connection.status !== "live" || !snapshot.uploadToken)
      throw new TransportError("Disconnected", "unsent", requestId);
    const headers = new Headers({ Authorization: "Bearer " + snapshot.uploadToken });
    if (typeof body === "string") headers.set("Content-Type", "application/json");
    // A transport may stall before reading the body or while decoding it.
    const { signal } = connection;
    const reading = new AbortController();
    const interrupted = new TransportError("Write interrupted", "unknown", requestId);
    const lost = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(interrupted), { signal: reading.signal }));
    try {
      const path = new URL(`/runs/${snapshot.run}/${resource}`, url);
      const response = await Promise.race([lost, fetch(path, { method: "POST", headers, body, signal })]);
      if (!response.ok) throw new TransportError("Write HTTP " + response.status, "unknown", requestId);
      const reply: unknown = await Promise.race([lost, response.json()]);
      if (!valid(reply) || reply.requestId !== requestId) throw new ValidationError("Invalid " + label + " reply");
      return reply;
    } catch (error) {
      if (error instanceof ValidationError || error instanceof TransportError) throw error;
      if (error instanceof SyntaxError) throw new ValidationError("Invalid upload JSON");
      throw interrupted;
    } finally {
      reading.abort();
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
    resource: string, valid: (value: unknown) => value is T, label: string,
    matches: (data: T) => boolean = () => true, attributed = false,
  ) {
    if (attributed && snapshot.historyToken && connection.status !== "live")
      throw new TransportError("Disconnected");
    const response = await getRun(resource);
    const body: unknown = await response.json().catch(() => { throw new ValidationError("Invalid history JSON"); });
    if (!valid(body) || ("run" in body && body.run !== snapshot.run) || !matches(body)) throw new ValidationError("Invalid " + label);
    return body;
  }
  const assetPath = (id: string) => "assets/" + encodeURIComponent(id) + "/";
  async function stateAt(assetId: string, at: string) {
    if (!api.isInstant(at)) throw new ValidationError("Invalid instant");
    const path = assetPath(assetId) + "state?at=" + encodeURIComponent(at);
    const body = await read(path, api.isAssetState, "historical Asset", state =>
      state.at === at && state.asset.id === assetId && !state.tasks?.some(t => t.assetId !== assetId || wrongView(t)), true);
    return { asset: body.asset, tasks: body.tasks ?? [] };
  }
  function current() {
    return {
      area, gateways: gateways.current, assets: assets.current, tasks: tasks.current, objects: objects.current,
      features: features.current, observations: observations.current, pluginControls: controls.current,
      jobs: jobs.current, plugins: plugins.current,
    } satisfies { [K in keyof Records]: Readonly<Records[K]> };
  }
  function outstandingCancellations(assetId: string) {
    return tasks.current.filter(t => t.assetId === assetId && t.execution.cancelRequested).map(t => t.id);
  }

  return {
    get session() { return snapshot.session; },
    get run() { return snapshot.run; },
    get mode() { return snapshot.mode; },
    get lastThread() { return snapshot.lastThread; },
    get outage() { return outage; },
    get activityCount() { return activityCount; },
    request,
    send: (input: Unsent) => request({ ...input, requestId: crypto.randomUUID() }),
    status: (): Status => connection.status,
    watchStatus: (callback: (status: Status) => void) => watch(statuses, callback),
    close() {
      if (connection.status === "closed") return;
      clearTimeout(retry);
      change({ status: "closed" });
      end();
    },
    get current() { return current(); },
    picture: (): Records => {
      const { gateways, assets, tasks, area, ...optional } = current();
      const present = Object.entries(optional).filter(([, list]) => list.length);
      return {
        gateways: [...gateways], assets: [...assets], tasks: [...tasks], ...(area && { area }),
        ...Object.fromEntries(present.map(([key, list]) => [key, [...list]])),
      };
    },
    watchPicture(callback: () => void) {
      const stop = watch(pictures, callback);
      callback();
      return stop;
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
    watchArea: (callback: (area: Api["OperatingArea"]) => void) => watch(areas, callback),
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
      const body = await read(resource, api.isSightingHistory, "sighting history", data =>
        data.sourceId === sourceId && data.thread === thread &&
        data.sightings.every(({ measurement: m }) => m.sourceId === sourceId && m.thread === thread));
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
    trail(assetId: string) {
      return read(assetPath(assetId) + "trail", api.isTrail, "trail", trail => trail.assetId === assetId);
    },
    stateAt,
    async assetAt(assetId: string, at: string) {
      return (await stateAt(assetId, at)).asset;
    },
    async workHistory(assetId: string) {
      const { decisions } = await read(assetPath(assetId) + "work", api.isWorkHistory, "work history", data =>
        data.assetId === assetId && data.decisions.every(d => {
          if (d.type === "accepted") return d.task.assetId === assetId && !wrongView(d.task);
          if (d.type === "cancelRequested" || d.type === "reordered") return ("requestedBy" in d) === (kind !== "gateway");
          return d.type !== "refused" || kind !== "gateway" || !("requestedBy" in d);
        }), true);
      return decisions;
    },
    async jobResults(jobId: string) {
      if (!api.isJobId(jobId)) throw new ValidationError("Invalid Job ID");
      const body = await read(`jobs/${jobId}/results`, api.isJobResults, "Job results", data => data.jobId === jobId);
      return body.results;
    },
    async replaceJobResults(jobId: string, input: Api["ReplaceJobResults"]) {
      if (!api.isJobId(jobId) || !api.isReplaceJobResults(input)) throw new ValidationError("Invalid Job results");
      const reply = await postRun(`jobs/${jobId}/results`, input.requestId, JSON.stringify(input), api.isJobResultsReply, "Job results");
      if (reply.type === "accepted" && reply.jobId !== jobId) throw new ValidationError("Invalid Job results reply");
      return reply;
    },
    async featureHistory(featureId: string) {
      const body = await read("features/" + encodeURIComponent(featureId), api.isFeatureHistory, "feature history", data =>
        data.featureId === featureId && data.events.every(e => e.feature.id === featureId && !wrongView(e.feature)), true);
      return body.events;
    },
    async activity(range?: ActivityRange) {
      if (range && range.run !== snapshot.run) throw new ValidationError("Different Run");
      const query = range ? `?after=${range.after}&through=${range.through}` : "";
      const { events } = await read("activity" + query, api.isActivity, "activity", data =>
        snapshot.session.kind === "interface" && (admin(snapshot.session) || !data.events.some(e => e.type === "management")));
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
