import { createServer } from "node:https";
import { once } from "node:events";
import { openRun } from "./run.js";
import { WebSocketServer, type WebSocket } from "ws";
import {
  version,
  isTrail,
  isAssetState,
  isInstant,
  isConnect,
  isHeartbeat,
  isRequestId,
  invalidRequest,
  isRequest,
  isServerMessage,
  type Api,
} from "@atlas-field-systems/api";

type Options = { data: string; key: Buffer; cert: string; now?: () => Date; port?: number };
export async function startCore(options: Options) {
  const server = createServer({ key: options.key, cert: options.cert });
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ origin, req }: { origin: string; req: import("node:http").IncomingMessage }) =>
      !origin || origin === "https://" + req.headers.host,
  });
  const ready = new Set<WebSocket>();
  function send(socket: WebSocket, message: Api["ServerMessage"]) {
    if (!isServerMessage(message)) throw Error("Invalid Core message");
    socket.send(JSON.stringify(message));
  }
  const state = openRun(options.data, options.now ?? (() => new Date()), (records, lateReport) => {
    for (const socket of ready) send(socket, { type: "update", records, lateReport });
  });
  server.on("request", (req, res) => {
    const [path, query] = (req.url ?? "").split("?");
    const match = /^\/runs\/([^/]+)\/assets\/(A[0-9]+)\/(trail|state)$/.exec(path);
    if (req.method !== "GET" || match?.[1] !== state.run) return res.writeHead(404).end();
    const [, , assetId, resource] = match;
    const at = new URLSearchParams(query).get("at");
    if (resource === "state" && !isInstant(at)) return res.writeHead(400).end();
    const body = resource === "trail" ? state.trail(assetId) : state.assetAt(assetId, at!);
    if (!body) return res.writeHead(404).end();
    if (!(resource === "trail" ? isTrail(body) : isAssetState(body)))
      return res.writeHead(500).end();
    res
      .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify(body));
  });
  sockets.on("connection", (socket) => {
    let session: Api["Session"] | undefined;
    let pulse: ReturnType<typeof setInterval>;
    const silence = setTimeout(() => socket.terminate(), 5000);
    socket.on("close", () => {
      clearInterval(pulse);
      clearTimeout(silence);
      if (ready.delete(socket) && session) state.disconnect(session);
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", (bytes, binary) => {
      if (socket.readyState !== socket.OPEN) return;
      if (binary) return socket.close(1003);
      let input;
      try {
        input = JSON.parse(bytes.toString());
      } catch {
        return socket.close(1007);
      }
      if (!session) {
        if (input?.version !== version) {
          send(socket, { type: "versionMismatch", version });
          return socket.close(1008);
        }
        if (!isConnect(input)) return socket.close(1008);
        const result = state.identify(input);
        if (result === "busy") return socket.close(4009, "Gateway still connected");
        if (result === "unknown") return socket.close(4004, "Unknown Gateway");
        session = result;
        send(socket, {
          type: "snapshot",
          version,
          mode: "open",
          run: state.run,
          session,
          records: state.records(),
        });
        ready.add(socket);
        silence.refresh();
        pulse = setInterval(() => send(socket, { type: "heartbeat" }), 1000);
      } else if (isHeartbeat(input)) {
        silence.refresh();
        state.heartbeat(session);
      } else if (isRequest(input)) {
        send(socket, state.request(session, input));
      } else if (isRequestId(input?.requestId)) {
        send(socket, {
          type: "refused",
          requestId: input.requestId,
          reason: invalidRequest(input),
        });
      } else socket.close(1008);
    });
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected TCP address");
  return {
    url: "https://127.0.0.1:" + address.port,
    async close() {
      const closed = once(sockets, "close");
      sockets.close();
      for (const socket of sockets.clients) socket.terminate();
      server.close();
      await Promise.all([closed, once(server, "close")]);
      state.close();
    },
  };
}
