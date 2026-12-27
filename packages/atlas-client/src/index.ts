import {
  version,
  isTrail,
  isAssetState,
  isInstant,
  isConnect,
  isRequest,
  invalidRequest,
  isServerMessage,
  type Api,
  type Asset,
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
export class VersionError extends Error {
  readonly clientVersion = version;
  readonly update: "core" | Api["Connect"]["kind"];
  constructor(
    readonly coreVersion: number,
    kind: Api["Connect"]["kind"],
  ) {
    const update = coreVersion < version ? "core" : kind;
    const component = { core: "Core", interface: "Interface", gateway: "the client (Gateway)" };
    super(`Core API ${coreVersion}, client API ${version}. Update ${component[update]}.`);
    this.update = update;
  }
}

type Identity<T = Api["Connect"]> = T extends unknown ? Omit<T, "version" | "type"> : never;
export async function connect(
  url: string,
  identity: Identity,
  options: { onVersionMismatch?: (error: VersionError) => void; signal?: AbortSignal } = {},
) {
  for (;;) {
    options.signal?.throwIfAborted();
    try {
      return await open(url, identity, options.signal);
    } catch (error) {
      if (!(error instanceof VersionError) || identity.kind !== "interface") throw error;
      options.onVersionMismatch?.(error);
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

async function open(url: string, identity: Identity, signal?: AbortSignal) {
  const hello = { ...identity, type: "connect", version };
  if (!isConnect(hello)) throw new ValidationError("Invalid identification");
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:") throw new ValidationError("HTTPS required");
  endpoint.protocol = "wss:";
  const socket = new WebSocket(endpoint);
  const assets = new Map<string, Asset>();
  const gateways = new Map<string, GatewayRecord>();
  const assetsChanged = watches<Asset>();
  const lateReports = watches<Api["LateReport"]>();
  function apply(records: Records) {
    for (const asset of records.assets) assets.set(asset.id, asset);
    for (const gateway of records.gateways) gateways.set(gateway.id, gateway);
    for (const asset of records.assets) assetsChanged.notify(asset.id, asset);
  }
  const pending = new Map<
    string,
    { resolve: (reply: Reply) => void; reject: (error: Error) => void }
  >();
  function request(input: Api["Request"]): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (!isRequest(input)) throw new ValidationError(invalidRequest(input));
      if (pending.has(input.requestId)) throw new ValidationError("Duplicate request ID");
      if (socket.readyState !== WebSocket.OPEN)
        throw new TransportError("Disconnected", "unsent", input.requestId);
      pending.set(input.requestId, { resolve, reject });
      socket.send(JSON.stringify(input));
    });
  }
  const snapshot = await new Promise<Api["Snapshot"]>((resolve, reject) => {
    const stop = () => {
      reject(signal?.reason);
      socket.close();
    };
    signal?.addEventListener("abort", stop, { once: true });
    function fail(error: Error) {
      signal?.removeEventListener("abort", stop);
      reject(error);
      for (const [id, call] of pending)
        call.reject(new TransportError(`${error.message} Request outcome unknown.`, "unknown", id));
      pending.clear();
      socket.close();
    }
    socket.onopen = () => socket.send(JSON.stringify(hello));
    socket.onclose = () => fail(new TransportError("Connection lost."));
    socket.onerror = () => fail(new TransportError("Connection failed."));
    let initialized = false;
    socket.onmessage = (event) => {
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return fail(new ValidationError("Invalid JSON"));
      }
      if (!isServerMessage(message)) return fail(new ValidationError("Invalid response"));
      if (!initialized && message.type !== "snapshot" && message.type !== "versionMismatch")
        return fail(new ValidationError("Expected initial snapshot"));
      switch (message.type) {
        case "versionMismatch":
          return fail(new VersionError(message.version, identity.kind));
        case "snapshot":
          if (initialized) return fail(new ValidationError("Duplicate snapshot"));
          initialized = true;
          signal?.removeEventListener("abort", stop);
          apply(message.records);
          return resolve(message);
        case "update":
          apply(message.records);
          if (message.lateReport)
            lateReports.notify(message.lateReport.assetId, message.lateReport);
          return;
        default:
          pending.get(message.requestId)?.resolve(message);
          pending.delete(message.requestId);
      }
    };
  });
  async function history(assetId: string, resource: string): Promise<unknown> {
    const path = "/runs/" + snapshot.run + "/assets/" + encodeURIComponent(assetId);
    const response = await fetch(new URL(path + "/" + resource, url));
    if (!response.ok) throw new TransportError("History HTTP " + response.status);
    try {
      return await response.json();
    } catch {
      throw new ValidationError("Invalid history JSON");
    }
  }
  async function assetAt(assetId: string, at: string) {
    if (!isInstant(at)) throw new ValidationError("Invalid instant");
    const body = await history(assetId, "state?at=" + encodeURIComponent(at));
    if (
      !isAssetState(body) ||
      body.run !== snapshot.run ||
      body.at !== at ||
      body.asset.id !== assetId
    )
      throw new ValidationError("Invalid historical Asset");
    return body.asset;
  }
  async function trail(assetId: string) {
    const body = await history(assetId, "trail");
    if (!isTrail(body) || body.assetId !== assetId || body.run !== snapshot.run)
      throw new ValidationError("Invalid trail");
    return body;
  }
  return {
    picture: (): Records => ({ gateways: [...gateways.values()], assets: [...assets.values()] }),
    trail,
    assetAt,
    watchAsset: assetsChanged.watch,
    watchLateReport: lateReports.watch,
    session: snapshot.session,
    run: snapshot.run,
    mode: snapshot.mode,
    asset: (id: string) => assets.get(id),
    gateway: (id: string) => gateways.get(id),
    request,
    close: () => socket.close(),
  };
}
