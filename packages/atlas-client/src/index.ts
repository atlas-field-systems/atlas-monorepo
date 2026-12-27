import {
  version,
  isTrail,
  isConnect,
  isRequest,
  isServerMessage,
  type Api,
  type Asset,
  type GatewayRecord,
  type Records,
  type Reply,
} from "@atlas-field-systems/api";

export class ValidationError extends Error {}
export class TransportError extends Error {}
export class VersionError extends Error {
  constructor(readonly coreVersion: number) {
    super(
      `Core API ${coreVersion}, client API ${version}. Update ${coreVersion < version ? "Core" : "the client"}.`,
    );
  }
}

type Identity<T = Api["Connect"]> = T extends unknown ? Omit<T, "version" | "type"> : never;
export async function connect(url: string, identity: Identity) {
  const hello = { ...identity, type: "connect", version };
  if (!isConnect(hello)) throw new ValidationError("Invalid identification");
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:") throw new ValidationError("HTTPS required");
  endpoint.protocol = "wss:";
  const socket = new WebSocket(endpoint);
  const assets = new Map<string, Asset>();
  const gateways = new Map<string, GatewayRecord>();
  const watches = new Map<string, Set<(asset: Asset) => void>>();
  function watchAsset(id: string, watch: (asset: Asset) => void) {
    const callbacks = watches.get(id) ?? new Set();
    watches.set(id, callbacks);
    callbacks.add(watch);
    return () => {
      callbacks.delete(watch);
    };
  }
  function apply(records: Records) {
    for (const asset of records.assets) assets.set(asset.id, asset);
    for (const gateway of records.gateways) gateways.set(gateway.id, gateway);
    for (const asset of records.assets)
      for (const watch of watches.get(asset.id) ?? []) watch(asset);
  }
  const pending = new Map<
    string,
    { resolve: (reply: Reply) => void; reject: (error: Error) => void }
  >();
  function request(input: Api["Request"]): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (!isRequest(input) || pending.has(input.requestId))
        throw new ValidationError("Invalid or duplicate request");
      if (socket.readyState !== WebSocket.OPEN) throw new TransportError("Disconnected");
      pending.set(input.requestId, { resolve, reject });
      socket.send(JSON.stringify(input));
    });
  }
  const snapshot = await new Promise<Api["Snapshot"]>((resolve, reject) => {
    function fail(error: Error) {
      reject(error);
      for (const call of pending.values()) call.reject(error);
      pending.clear();
      socket.close();
    }
    socket.onopen = () => socket.send(JSON.stringify(hello));
    socket.onclose = () => fail(new TransportError("Connection lost. Pending outcomes unknown."));
    socket.onerror = () => fail(new TransportError("Connection failed"));
    socket.onmessage = (event) => {
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return fail(new ValidationError("Invalid JSON"));
      }
      if (!isServerMessage(message)) return fail(new ValidationError("Invalid response"));
      switch (message.type) {
        case "versionMismatch":
          return fail(new VersionError(message.version));
        case "snapshot":
          apply(message.records);
          return resolve(message);
        case "update":
          return apply(message.records);
        default:
          pending.get(message.requestId)?.resolve(message);
          pending.delete(message.requestId);
      }
    };
  });
  async function trail(assetId: string) {
    const response = await fetch(
      new URL("/runs/" + snapshot.run + "/assets/" + encodeURIComponent(assetId) + "/trail", url),
    );
    if (!response.ok) throw new TransportError("Trail HTTP " + response.status);
    const body: unknown = await response.json();
    if (!isTrail(body) || body.assetId !== assetId || body.run !== snapshot.run)
      throw new ValidationError("Invalid trail");
    return body;
  }
  return {
    picture: (): Records => ({ gateways: [...gateways.values()], assets: [...assets.values()] }),
    trail,
    watchAsset,
    session: snapshot.session,
    run: snapshot.run,
    mode: snapshot.mode,
    asset: (id: string) => assets.get(id),
    gateway: (id: string) => gateways.get(id),
    request,
    close: () => socket.close(),
  };
}
