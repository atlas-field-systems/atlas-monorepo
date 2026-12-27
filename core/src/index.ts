import { randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { once } from "node:events";
import { openRun } from "./run.js";
import { WebSocketServer, type WebSocket } from "ws";
import {
  version,
  isTrail,
  isWorkHistory,
  isTargetAsset,
  isAttemptedAction,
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

// Preserve recognizable Command inputs without copying arbitrary request fields into history.
function attemptedAction(input: unknown) {
  if (!input || typeof input !== "object" || !("command" in input)) return;
  const action = {
    command: input.command,
    altitude: "altitude" in input ? input.altitude : undefined,
    position:
      "position" in input && input.position && typeof input.position === "object"
        ? {
            latitude: "latitude" in input.position ? input.position.latitude : undefined,
            longitude: "longitude" in input.position ? input.position.longitude : undefined,
            altitude: "altitude" in input.position ? input.position.altitude : undefined,
          }
        : undefined,
  };
  if (isAttemptedAction(action)) return action;
  const name = { command: input.command };
  if (isAttemptedAction(name)) return name;
}

function operationalTask(task: Api["TaskRecord"]): Api["OperationalTask"] {
  return {
    id: task.id,
    assetId: task.assetId,
    action: task.action,
    execution: task.execution,
    cancellation: task.cancellation && {
      requestedAt: task.cancellation.requestedAt,
      confirmedAt: task.cancellation.confirmedAt,
      confirmedBy: task.cancellation.confirmedBy,
    },
    createdAt: "attribution" in task ? task.attribution.createdAt : task.createdAt,
  };
}
function view(session: Api["Session"], records: Api["Records"]): Api["Records"] {
  if (session.kind === "interface") return records;
  return {
    gateways: records.gateways.map(({ id, name, assetIds, contact, health }) => ({
      id,
      name,
      assetIds,
      contact,
      health,
    })),
    assets: records.assets,
    tasks: records.tasks?.map(operationalTask),
  };
}

type Options = { data: string; key: Buffer; cert: string; now?: () => Date; port?: number };
export async function startCore(options: Options) {
  const server = createServer({ key: options.key, cert: options.cert });
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ origin, req }: { origin: string; req: import("node:http").IncomingMessage }) =>
      !origin || origin === "https://" + req.headers.host,
  });
  const interfaceTokens = new Set<string>();
  const ready = new Map<WebSocket, Api["Session"]>();
  function send(socket: WebSocket, message: Api["ServerMessage"]) {
    if (!isServerMessage(message)) throw Error("Invalid Core message");
    socket.send(JSON.stringify(message));
  }
  const clock = options.now ?? (() => new Date());
  function broadcast(records: Api["Records"], lateReport?: Api["LateReport"]) {
    for (const [socket, session] of ready) {
      if (socket.readyState !== socket.OPEN) continue;
      if (session.kind === "gateway") state.recordDispatch(session.id, records);
      send(socket, { type: "update", records: view(session, records), lateReport });
    }
  }
  let state = openRun(options.data, clock, broadcast);
  let closing: Promise<void> | undefined;
  async function shutdown(archived: boolean) {
    const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
    sockets.close();
    for (const socket of sockets.clients) socket.terminate();
    server.close();
    await closed;
    if (!archived) state.close();
  }
  function endRun(actor: Api["Ended"]["actor"], stop: boolean, acknowledge?: () => void) {
    state.archive(actor, stop);
    ready.clear();
    interfaceTokens.clear();
    if (stop) return (closing = shutdown(true));
    state = openRun(options.data, clock, broadcast);
    acknowledge?.();
    for (const peer of sockets.clients) peer.close(4000, "Run ended");
  }
  server.on("request", (req, res) => {
    const [path, query] = (req.url ?? "").split("?");
    const match = /^\/runs\/([^/]+)\/assets\/(A[0-9]+)\/(trail|state|work)$/.exec(path);
    if (req.method !== "GET" || match?.[1] !== state.run) return res.writeHead(404).end();
    const [, , assetId, resource] = match;
    const at = new URLSearchParams(query).get("at");
    if (resource === "state" && !isInstant(at)) return res.writeHead(400).end();
    const full = interfaceTokens.has(req.headers.authorization ?? "");
    let body;
    if (resource === "work") {
      const decisions = state.workHistory(assetId);
      if (!decisions) return res.writeHead(404).end();

      body = {
        run: state.run,
        assetId,
        decisions: decisions.map((decision) => {
          if (
            decision.type === "handedOff" ||
            decision.type === "confirmedUnsent" ||
            decision.type === "queue" ||
            decision.type === "task"
          )
            return decision;
          const { type, decidedAt } = decision;
          if (decision.type === "cancelRequested")
            return full ? decision : { type, decidedAt, targets: decision.targets };
          if (decision.type === "reordered")
            return full ? decision : { type, decidedAt, wantedQueue: decision.wantedQueue };
          if (decision.type === "refused")
            return {
              type,
              decidedAt,
              action: decision.action,
              reason: decision.reason,
              doItNow: decision.doItNow,
            };
          return {
            type,
            decidedAt,
            targets: decision.targets,
            task: full ? decision.task : operationalTask(decision.task),
          };
        }),
      };
      if (!isWorkHistory(body)) return res.writeHead(500).end();
    } else if (resource === "state") {
      const past = state.assetAt(assetId, at!);
      if (!past) return res.writeHead(404).end();
      body = full ? past : { ...past, tasks: past.tasks?.map(operationalTask) };
      if (!isAssetState(body)) return res.writeHead(500).end();
    } else {
      body = state.trail(assetId);
      if (!body) return res.writeHead(404).end();
      if (!isTrail(body)) return res.writeHead(500).end();
    }
    res
      .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify(body));
  });
  sockets.on("connection", (socket) => {
    let historyToken: string | undefined;
    let session: Api["Session"] | undefined;
    let pulse: ReturnType<typeof setInterval>;
    const silence = setTimeout(() => socket.terminate(), 5000);
    socket.on("close", () => {
      if (historyToken) interfaceTokens.delete("Bearer " + historyToken);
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
        if (session.kind === "interface") {
          historyToken = randomUUID();
          interfaceTokens.add("Bearer " + historyToken);
        }
        const records = state.records();
        if (session.kind === "gateway") state.recordDispatch(session.id, records);
        send(socket, {
          type: "snapshot",
          historyToken,
          version,
          mode: "open",
          run: state.run,
          session,
          records: view(session, records),
        });
        ready.set(socket, session);
        silence.refresh();
        pulse = setInterval(() => send(socket, { type: "heartbeat" }), 1000);
      } else if (isHeartbeat(input)) {
        silence.refresh();
        state.heartbeat(session);
      } else if (isRequest(input)) {
        if (input.type !== "endRun") return send(socket, state.request(session, input));
        const { requestId } = input;
        if (session.kind !== "interface" || session.role !== "admin")
          return send(socket, { type: "refused", requestId, reason: "Admin required" });
        if (input.run !== state.run)
          return send(socket, { type: "refused", requestId, reason: "Run no longer active" });
        endRun(session, false, () => send(socket, { type: "accepted", requestId }));
      } else if (isRequestId(input?.requestId)) {
        const reason = invalidRequest(input);
        if (input.type === "command" && isTargetAsset(input.assetId)) {
          const action = attemptedAction(input.action);
          if (action)
            state.refusedCommand(
              session,
              input.assetId,
              action,
              reason,
              input.doItNow === true ? true : undefined,
            );
        }
        send(socket, { type: "refused", requestId: input.requestId, reason });
      } else socket.close(1008);
    });
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected TCP address");
  return {
    url: "https://127.0.0.1:" + address.port,
    inspectRun() {
      if (closing) throw Error("Core has no active Run connection");
      return state.inspectRun();
    },
    async endRun(run: string, { stop = false } = {}) {
      if (closing || run !== state.run) throw Error("Run no longer active");
      await endRun("local", stop);
    },
    close() {
      return (closing ??= shutdown(false));
    },
  };
}
